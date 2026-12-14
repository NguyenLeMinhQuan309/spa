# Thiết kế ứng dụng quản lý spa (kiểu KiotViet Salon)

**Stack chốt:** Vite + React (JavaScript) · Rust (Axum + SQLx) · PostgreSQL
**Mobile:** PWA (cùng một codebase web), có đường lui sang Capacitor/Tauri nếu cần lên cửa hàng ứng dụng.

---

## 1. Phạm vi chức năng

| Module | Chức năng chính |
|---|---|
| Lịch hẹn | Xem lịch theo ngày/tuần, theo nhân viên/phòng, kéo thả, chống trùng lịch, nhắc lịch |
| Bán hàng (POS) | Hóa đơn dịch vụ + sản phẩm, giảm giá, nhiều hình thức thanh toán, in bill |
| Khách hàng (CRM) | Hồ sơ, lịch sử dịch vụ, ghi chú tình trạng da, nhóm khách, điểm tích lũy |
| Liệu trình & thẻ | Bán gói liệu trình (ví dụ 10 buổi), thẻ trả trước, trừ buổi/trừ tiền khi dùng |
| Dịch vụ & sản phẩm | Danh mục, giá, thời lượng, định mức nguyên liệu mỗi dịch vụ |
| Kho | Nhập/xuất/kiểm kho, tồn kho, tự động trừ kho khi bán hoặc dùng dịch vụ |
| Nhân viên | Chấm công, ca làm, hoa hồng (theo dịch vụ, sản phẩm, tua), phân quyền |
| Sổ quỹ | Thu/chi, đóng ca, đối soát tiền mặt |
| Báo cáo | Doanh thu, công nợ, hiệu suất nhân viên, khách quay lại, tồn kho |
| Hệ thống | Đa chi nhánh, phân quyền, nhật ký thao tác |
| Đặt lịch online | Khách tự đặt lịch bằng tên và số điện thoại (không xác thực OTP), xem và hủy lịch đã đặt từ máy mình |

---

## 2. Kiến trúc tổng thể

Dùng **modular monolith**: dễ làm, dễ deploy, đủ cho một chuỗi spa. Khi lớn mới tách service.

```
┌──────────────────────────────────────────────┐
│ React + Vite (một codebase)                  │
│  ├─ Desktop: quầy lễ tân, quản lý, POS       │
│  └─ Mobile: PWA (nhân viên, khách hàng)      │
└───────────────┬──────────────────────────────┘
                │ HTTPS REST + WebSocket + Web Push
┌───────────────▼──────────────────────────────┐
│ Nginx / Caddy (TLS, gzip, static)            │
└───────────────┬──────────────────────────────┘
┌───────────────▼──────────────────────────────┐
│ Rust API (Axum + Tokio + SQLx)               │
│  ├─ auth: JWT access + refresh, argon2       │
│  ├─ middleware: tenant/branch, RBAC, log     │
│  ├─ modules: appointment, pos, customer,     │
│  │   package, inventory, staff, report,      │
│  │   cashbook                                │
│  └─ jobs: nhắc lịch (Zalo/SMS/Web Push),     │
│      hết hạn gói, tổng hợp báo cáo           │
└───────┬───────────────────────┬──────────────┘
        │                       │
┌───────▼────────┐      ┌───────▼────────┐   ┌────────────┐
│ PostgreSQL     │      │ Redis (tuỳ chọn)│  │ MinIO / S3 │
│ dữ liệu chính  │      │ cache, queue    │  │ ảnh khách  │
└────────────────┘      └─────────────────┘  └────────────┘
```

### Quyết định quan trọng

- **Đa tenant:** mọi bảng nghiệp vụ có `tenant_id`, nhiều bảng có thêm `branch_id`. Có thể bật Row-Level Security của Postgres làm lớp bảo vệ thứ hai.
- **Tiền:** `BIGINT` theo đồng VND, không dùng float hay decimal.
- **Thời gian:** `timestamptz`, lưu UTC, hiển thị theo múi giờ chi nhánh.
- **ID:** UUID v7, sắp xếp được theo thời gian, tốt cho index.
- **Chống trùng lịch:** dùng `EXCLUDE USING gist` của Postgres, không chỉ kiểm tra ở code.
- **Thanh toán:** một transaction duy nhất gồm tạo hóa đơn, ghi thanh toán, trừ kho, trừ buổi/thẻ, tính hoa hồng, ghi sổ quỹ.
- **Hóa đơn bất biến:** chụp lại tên và giá vào `invoice_items`; hóa đơn đã thanh toán không sửa, chỉ `void` và tạo bút toán đảo.

---

## 3. Thiết kế cơ sở dữ liệu

### 3.1 Sơ đồ quan hệ (rút gọn)

```
tenants ─┬─ branches ─┬─ rooms
         │            ├─ staff ── staff_shifts, commissions
         │            ├─ appointments ── appointment_items
         │            ├─ invoices ── invoice_items, payments
         │            └─ stock_movements ── products
         ├─ customers ── customer_packages ── package_usages
         ├─ services ── service_materials ── products
         └─ users ── roles
```

### 3.2 SQL cốt lõi

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- tìm khách theo tên/sđt

-- ========== TỔ CHỨC & PHÂN QUYỀN ==========
CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branches (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  address text,
  phone text,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE rooms (            -- phòng / giường
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES branches(id),
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE roles (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  permissions text[] NOT NULL DEFAULT '{}'  -- 'invoice.create', 'report.view', ...
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  username text NOT NULL,
  password_hash text NOT NULL,              -- argon2
  role_id uuid NOT NULL REFERENCES roles(id),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, username)
);

CREATE TABLE staff (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  user_id uuid REFERENCES users(id),
  full_name text NOT NULL,
  phone text,
  position text,                            -- kỹ thuật viên, lễ tân, ...
  base_salary bigint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE staff_shifts (                 -- ca làm / chấm công
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES staff(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  checked_in_at timestamptz,
  checked_out_at timestamptz
);

-- ========== KHÁCH HÀNG ==========
CREATE TABLE customers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  full_name text NOT NULL,
  phone text,
  birthday date,
  gender text,
  skin_note text,                           -- tình trạng da, dị ứng, lưu ý
  source text,
  points int NOT NULL DEFAULT 0,
  wallet_balance bigint NOT NULL DEFAULT 0,
  photo_consent_at timestamptz,             -- khách đồng ý chụp/lưu ảnh
  first_visit_at timestamptz,               -- lần đầu có hóa đơn đã thanh toán (phân loại khách mới / cũ)
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id, code)
);
CREATE INDEX ON customers (tenant_id, phone);
CREATE INDEX customers_name_trgm ON customers USING gin (full_name gin_trgm_ops);

-- ========== DỊCH VỤ & SẢN PHẨM ==========
CREATE TABLE categories (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('service','product')),
  name text NOT NULL
);

CREATE TABLE services (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  category_id uuid REFERENCES categories(id),
  name text NOT NULL,
  price bigint NOT NULL,
  duration_min int NOT NULL,
  -- Hoa hồng cho người LÀM dịch vụ (kỹ thuật viên)
  perform_comm_type text NOT NULL DEFAULT 'percent'
    CHECK (perform_comm_type IN ('percent','fixed')),
  perform_comm_value bigint NOT NULL DEFAULT 0,  -- percent: đơn vị 0.01% (1500 = 15%); fixed: VND
  -- Hoa hồng cho người TƯ VẤN BÁN
  sell_comm_type text NOT NULL DEFAULT 'percent'
    CHECK (sell_comm_type IN ('percent','fixed')),
  sell_comm_value bigint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);

-- Ghi đè hoa hồng theo từng nhân viên cho từng dịch vụ (không bắt buộc)
CREATE TABLE staff_service_commissions (
  staff_id uuid REFERENCES staff(id),
  service_id uuid REFERENCES services(id),
  perform_comm_type text CHECK (perform_comm_type IN ('percent','fixed')),
  perform_comm_value bigint,
  sell_comm_type text CHECK (sell_comm_type IN ('percent','fixed')),
  sell_comm_value bigint,
  PRIMARY KEY (staff_id, service_id)
);

CREATE TABLE products (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  category_id uuid REFERENCES categories(id),
  sku text NOT NULL,
  name text NOT NULL,
  unit text,
  cost_price bigint NOT NULL DEFAULT 0,
  sale_price bigint NOT NULL DEFAULT 0,
  is_retail boolean NOT NULL DEFAULT true,  -- bán lẻ hay chỉ dùng nội bộ
  UNIQUE (tenant_id, sku)
);

CREATE TABLE service_materials (            -- định mức nguyên liệu mỗi lần làm
  service_id uuid REFERENCES services(id),
  product_id uuid REFERENCES products(id),
  quantity numeric(12,3) NOT NULL,
  PRIMARY KEY (service_id, product_id)
);

-- ========== KHO ==========
CREATE TABLE stock_movements (              -- nguồn sự thật của tồn kho
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES branches(id),
  product_id uuid NOT NULL REFERENCES products(id),
  qty numeric(12,3) NOT NULL,               -- dương = nhập, âm = xuất
  reason text NOT NULL,                     -- purchase|sale|service_use|adjust|transfer
  ref_type text,
  ref_id uuid,
  unit_cost bigint,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON stock_movements (branch_id, product_id);

CREATE TABLE stock_levels (                 -- bảng cache tồn, cập nhật cùng transaction
  branch_id uuid,
  product_id uuid,
  qty numeric(12,3) NOT NULL DEFAULT 0,
  PRIMARY KEY (branch_id, product_id)
);

-- ========== LỊCH HẸN ==========
CREATE TABLE appointments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  customer_id uuid REFERENCES customers(id),
  starts_at timestamptz NOT NULL,           -- = giờ bắt đầu sớm nhất của các dịch vụ (app tự tính)
  ends_at timestamptz NOT NULL,             -- = giờ kết thúc muộn nhất của các dịch vụ
  status text NOT NULL DEFAULT 'booked'     -- "trạng thái khách"
    CHECK (status IN ('booked','confirmed','arrived','in_service',
                      'done','cancelled','no_show')),
  payment_status text NOT NULL DEFAULT 'unpaid'   -- "trạng thái thanh toán"
    CHECK (payment_status IN ('unpaid','partial','paid')),
  source text,                              -- gọi điện, Zalo, web, tại quầy
  note text,
  invoice_id uuid,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX ON appointments (branch_id, starts_at);
CREATE INDEX ON appointments (branch_id, status, payment_status);

-- Mỗi dịch vụ trong lịch hẹn có nhân viên, phòng và giờ làm riêng
CREATE TABLE appointment_items (
  id uuid PRIMARY KEY,
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES services(id),
  staff_id uuid REFERENCES staff(id),       -- người làm dịch vụ
  seller_staff_id uuid REFERENCES staff(id),-- người tư vấn bán
  room_id uuid REFERENCES rooms(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  price bigint NOT NULL,                    -- chụp giá lúc đặt (có thể sửa nếu có quyền)
  blocks_slot boolean NOT NULL DEFAULT true,-- false khi lịch cha bị huỷ / no_show (cập nhật cùng transaction)
  CHECK (ends_at > starts_at),
  -- Một nhân viên không thể làm 2 dịch vụ chồng giờ nhau
  EXCLUDE USING gist (
    staff_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (blocks_slot AND staff_id IS NOT NULL),
  -- Một phòng/giường cũng vậy
  EXCLUDE USING gist (
    room_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (blocks_slot AND room_id IS NOT NULL)
);
CREATE INDEX ON appointment_items (appointment_id);
CREATE INDEX ON appointment_items (staff_id, starts_at);

-- ========== LIỆU TRÌNH & THẺ ==========
CREATE TABLE packages (                     -- mẫu gói bán ra
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  price bigint NOT NULL,
  validity_days int,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE package_items (
  package_id uuid REFERENCES packages(id),
  service_id uuid REFERENCES services(id),
  sessions int NOT NULL,
  PRIMARY KEY (package_id, service_id)
);

CREATE TABLE customer_packages (            -- gói khách đã mua
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id),
  package_id uuid NOT NULL REFERENCES packages(id),
  invoice_id uuid,
  purchased_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz
);

CREATE TABLE customer_package_balances (
  customer_package_id uuid REFERENCES customer_packages(id),
  service_id uuid REFERENCES services(id),
  remaining int NOT NULL CHECK (remaining >= 0),
  PRIMARY KEY (customer_package_id, service_id)
);

CREATE TABLE package_usages (               -- mỗi lần trừ buổi
  id uuid PRIMARY KEY,
  customer_package_id uuid NOT NULL REFERENCES customer_packages(id),
  service_id uuid NOT NULL REFERENCES services(id),
  invoice_item_id uuid,
  staff_id uuid REFERENCES staff(id),
  used_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wallet_transactions (          -- thẻ trả trước / ví
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id),
  amount bigint NOT NULL,                   -- + nạp, - tiêu
  reason text NOT NULL,
  invoice_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ========== HÓA ĐƠN & THANH TOÁN ==========
CREATE TABLE invoices (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  code text NOT NULL,
  customer_id uuid REFERENCES customers(id),
  appointment_id uuid REFERENCES appointments(id),
  subtotal bigint NOT NULL,
  discount bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL,
  paid bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','paid','partial','void')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX ON invoices (branch_id, created_at);

CREATE TABLE invoice_items (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  item_type text NOT NULL
    CHECK (item_type IN ('service','product','package','topup')),
  ref_id uuid NOT NULL,
  name text NOT NULL,                       -- chụp lại tên tại thời điểm bán
  qty numeric(12,3) NOT NULL DEFAULT 1,
  unit_price bigint NOT NULL,
  discount bigint NOT NULL DEFAULT 0,
  line_total bigint NOT NULL,
  staff_id uuid REFERENCES staff(id),       -- người làm dịch vụ
  seller_staff_id uuid REFERENCES staff(id),-- người tư vấn bán
  appointment_item_id uuid REFERENCES appointment_items(id),
  paid_by_package_id uuid REFERENCES customer_packages(id)
);

CREATE TABLE payments (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  method text NOT NULL
    CHECK (method IN ('cash','bank','card','wallet','momo','zalopay')),
  amount bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ========== HOA HỒNG & SỔ QUỸ ==========
CREATE TABLE commissions (
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES staff(id),
  invoice_item_id uuid NOT NULL REFERENCES invoice_items(id),
  role text NOT NULL CHECK (role IN ('perform','sell')),  -- làm dịch vụ | tư vấn bán
  base_amount bigint NOT NULL,              -- số tiền dùng để tính (sau giảm giá)
  rate_type text NOT NULL CHECK (rate_type IN ('percent','fixed')),
  rate_value bigint NOT NULL,               -- chụp lại mức hoa hồng lúc tính
  amount bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON commissions (staff_id, created_at);

CREATE TABLE cash_entries (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES branches(id),
  kind text NOT NULL CHECK (kind IN ('in','out')),
  amount bigint NOT NULL,
  method text,                              -- cash | bank | card | momo | ...
  category text,
  note text,
  ref_type text,
  ref_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ========== ẢNH, THÔNG BÁO, OTP ==========
CREATE TABLE customer_photos (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id),
  appointment_id uuid REFERENCES appointments(id),
  storage_key text NOT NULL,                -- khóa trong MinIO/S3 (bucket riêng tư)
  kind text,                                -- before | after | other
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (                      -- đăng ký Web Push
  id uuid PRIMARY KEY,
  user_id uuid REFERENCES users(id),
  customer_id uuid REFERENCES customers(id),
  push_subscription jsonb NOT NULL,         -- endpoint + keys (chuẩn VAPID)
  user_agent text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id IS NOT NULL OR customer_id IS NOT NULL)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  user_id uuid,
  customer_id uuid,
  channel text NOT NULL,                    -- webpush | zalo | sms
  kind text NOT NULL,                       -- appointment_reminder, promo, ...
  title text NOT NULL,
  body text,
  payload jsonb,
  sent_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE otp_codes (
  id uuid PRIMARY KEY,
  phone text NOT NULL,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE refresh_tokens (               -- xoay vòng theo từng thiết bị
  id uuid PRIMARY KEY,
  user_id uuid REFERENCES users(id),
  customer_id uuid REFERENCES customers(id),
  token_hash text NOT NULL,
  device_label text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE idempotency_keys (             -- chống ghi trùng khi gửi lại (offline)
  key text PRIMARY KEY,
  user_id uuid NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ========== NHẬT KÝ ==========
CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  tenant_id uuid,
  user_id uuid,
  action text NOT NULL,
  entity text,
  entity_id uuid,
  diff jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

### 3.3 Lưu ý

- Tồn kho lấy từ `stock_movements`; `stock_levels` chỉ là cache, cập nhật trong cùng transaction.
- Số dư buổi trong gói có `CHECK (remaining >= 0)` để không bao giờ âm.
- Xóa mềm (`deleted_at`) với khách hàng; dữ liệu tài chính không xóa cứng.
- **Chống trùng giờ nằm ở `appointment_items`**, không phải `appointments`, vì một lịch hẹn có nhiều dịch vụ, mỗi dịch vụ do một nhân viên làm ở một khung giờ riêng. Khi lịch hẹn bị huỷ hoặc `no_show`, đặt `blocks_slot = false` cho các dịch vụ của nó trong cùng transaction để nhả giờ.
- `appointments.starts_at/ends_at` chỉ là khoảng bao ngoài, backend tự tính từ các dịch vụ để màn hình danh sách lọc và sắp xếp nhanh.
- `appointments.payment_status` được cập nhật mỗi khi có thanh toán, để lọc "trạng thái thanh toán" trên mobile không phải join sang hóa đơn.

---

## 4. Backend Rust

**Thư viện:** `axum`, `tokio`, `sqlx` (Postgres, kiểm tra query lúc compile), `serde`, `jsonwebtoken`, `argon2`, `tower-http` (CORS, trace), `validator`, `tracing`, `uuid`, `time`, `utoipa` (tài liệu OpenAPI), `web-push` (gửi Web Push), `webauthn-rs` (passkey, tùy chọn).

### Cấu trúc thư mục

```
backend/
├─ Cargo.toml
├─ migrations/                 # sqlx migrate
└─ src/
   ├─ main.rs                  # khởi tạo, router, graceful shutdown
   ├─ config.rs
   ├─ error.rs                 # AppError -> HTTP response
   ├─ auth/                    # login, jwt, extractor CurrentUser, OTP
   ├─ middleware/              # tenant context, rbac, request id, idempotency
   ├─ modules/
   │  ├─ appointment/  { handler.rs, service.rs, repo.rs, dto.rs }
   │  ├─ pos/                  # hóa đơn, thanh toán (transaction lớn nhất)
   │  ├─ customer/
   │  ├─ package/
   │  ├─ inventory/
   │  ├─ staff/
   │  ├─ cashbook/
   │  ├─ report/
   │  └─ public_booking/       # API đặt lịch online cho khách
   └─ jobs/                    # nhắc lịch, hết hạn gói, gửi push
```

Mỗi module chia 3 lớp: **handler** (HTTP) → **service** (nghiệp vụ) → **repo** (SQL).

### Luồng thanh toán (một transaction)

```rust
// pseudo
let mut tx = pool.begin().await?;
// 1. tạo invoice + invoice_items (chụp tên, giá)
// 2. item dịch vụ có paid_by_package_id: trừ remaining, ghi package_usages
//    UPDATE customer_package_balances SET remaining = remaining - 1
//    WHERE ... AND remaining > 0   -- kiểm tra rows_affected == 1
// 3. item sản phẩm / định mức dịch vụ: ghi stock_movements, cập nhật stock_levels
// 4. ghi payments; nếu method = wallet: trừ wallet_balance + wallet_transactions
// 5. tính commissions: mỗi dòng có thể sinh 2 bản ghi
//    - role='perform' cho staff_id (người làm)
//    - role='sell'    cho seller_staff_id (người tư vấn bán)
//    mức hoa hồng: staff_service_commissions (nếu có) -> nếu không thì lấy từ services
// 6. ghi cash_entries (kind='in', kèm method) cho mọi khoản thanh toán thật,
//    trừ method = 'wallet' (tiền đã được ghi sổ lúc nạp ví)
// 7. appointment.status = 'done', cộng điểm khách
tx.commit().await?;
```

Dùng `SELECT ... FOR UPDATE` hoặc `UPDATE ... WHERE remaining > 0` để hai thu ngân không trừ cùng một số dư cùng lúc.

---

## 5. API chính (REST)

```
# Xác thực
POST   /auth/login                POST /auth/refresh        POST /auth/logout
POST   /auth/password             (đổi mật khẩu; thu hồi các phiên khác)
GET    /me                        (tên đăng nhập, vai trò, quyền)
POST   /auth/otp/request          POST /auth/otp/verify     (khách hàng)
POST   /auth/customer/refresh     POST /auth/customer/logout   (cookie riêng spa_crt)

# Nhân viên / quản lý
GET    /appointments?from=&to=&branch_id=&staff_ids=&status=&payment_status=
POST   /appointments              PATCH /appointments/:id   (đổi giờ, đổi trạng thái)
PATCH  /appointments/:id/items/:item_id        (đổi nhân viên / giờ của một dịch vụ)
GET    /staff/availability?starts_at=&ends_at=&service_id=   (nhân viên rảnh trong khung giờ)
GET    /dashboard?range=today|yesterday|last7|this_month|last_month&branch_id=
GET    /dashboard/traffic?range=&group=hour|day|weekday
GET    /dashboard/revenue?range=&group=hour|day|weekday
GET    /dashboard/top-staff?range=&by=revenue|count|commission&role=perform|sell
GET    /dashboard/top-services?range=
GET    /notifications?unread=true  PATCH /notifications/:id/read  POST /notifications/read-all
GET    /customers?q=              POST /customers           GET /customers/:id/history
GET    /services                  GET /products
POST   /invoices                  POST /invoices/:id/payments   POST /invoices/:id/void
POST   /customers/:id/packages    (bán gói)
POST   /customers/:id/wallet/topup
POST   /inventory/receipts        POST /inventory/adjust    GET /inventory/levels
POST   /shifts/check-in           POST /shifts/check-out
GET    /shifts?from=&to=&branch_id=   POST /shifts   PATCH /shifts/:id   DELETE /shifts/:id
GET    /me/staff                  GET /me/shifts            GET /me/appointments   GET /me/commissions
GET    /roles                     POST /roles               PATCH /roles/:id       DELETE /roles/:id
GET    /accounts                  (danh sách tài khoản đăng nhập)
POST   /staff/:id/account         GET /staff/:id/account    PATCH /staff/:id/account  (tạo, đặt lại mật khẩu, khóa)
GET    /staff/:id/commissions?month=
GET    /payroll?branch_id=&month=YYYY-MM     (bảng lương: lương cơ bản, ngày công, hoa hồng)
GET    /payroll/lines?branch_id=&month=&staff_id=   (dòng hoa hồng để xuất Excel)
GET    /reports/revenue?from=&to=&group_by=day|service|staff
POST   /uploads/presign           (xin presigned URL tải ảnh)
POST   /devices               DELETE /devices   POST /devices/test   (Web Push)
GET    /ws/calendar               (WebSocket cập nhật lịch realtime)

# Khách hàng (đặt lịch online)
GET    /public/:tenant_id/info    (chi nhánh, dịch vụ, nhân viên nhận lịch online; không cần đăng nhập)
GET    /public/:tenant_id/slots?branch_id=&date=&service_ids=&staff_id=   (giờ trống)
POST   /public/:tenant_id/appointments            (đặt lịch bằng tên + số điện thoại, trả về manage_token)
GET    /public/:tenant_id/appointments/:id        POST /public/:tenant_id/appointments/:id/cancel   (header X-Booking-Token)
# Các API dưới đây cần đăng nhập OTP; vẫn còn trong backend nhưng trang đặt lịch không dùng
GET    /customer/me               GET /customer/appointments
POST   /customer/appointments     PATCH /customer/appointments/:id   (chỉ hủy, trước 2 giờ)
GET    /customer/packages         GET /customer/history
PATCH  /branches/:id              (giờ mở cửa, bật/tắt đặt online)
```

- Mọi API khách hàng luôn lọc theo `customer_id` lấy từ token, không lấy từ request.
- Mọi thao tác ghi từ mobile/offline gửi kèm header `Idempotency-Key`.
- Giữ prefix `/v1` ổn định; thêm `GET /app/min-version` để buộc làm mới khi có thay đổi lớn.
- Xung đột giờ (vi phạm `EXCLUDE`) trả `409 Conflict`.

---

## 6. Frontend: Vite + React (JavaScript)

**Thư viện gợi ý**

| Nhu cầu | Thư viện |
|---|---|
| Build | Vite |
| Router | React Router |
| Dữ liệu server | TanStack Query |
| State UI/giỏ POS | Zustand |
| UI | Ant Design (responsive) |
| Lịch | FullCalendar hoặc `react-big-calendar` |
| Form | React Hook Form |
| Biểu đồ | Recharts |
| Ngày giờ | dayjs |
| PWA | `vite-plugin-pwa` (Workbox) |
| Offline | IndexedDB (`idb`) + TanStack Query persist |
| Nén ảnh | `browser-image-compression` |

Lưu ý: lịch theo nhân viên/phòng của FullCalendar (resource view) thuộc gói Premium trả phí. Nếu không muốn mua, có thể dùng `react-big-calendar` (có hỗ trợ resource) hoặc tự dựng cột theo nhân viên.

### Cấu trúc thư mục

```
web/
├─ vite.config.js            # + vite-plugin-pwa
└─ src/
   ├─ app/                   # router, providers, layout (desktop / mobile)
   ├─ api/                   # axios client, interceptor refresh token
   ├─ features/
   │  ├─ calendar/           # lịch hẹn, kéo thả
   │  ├─ pos/                # giỏ, thanh toán
   │  ├─ customers/
   │  ├─ services/  products/  inventory/
   │  ├─ packages/
   │  ├─ staff/              # lịch cá nhân, check-in, hoa hồng (mobile)
   │  ├─ booking/            # đặt lịch online (khách)
   │  ├─ cashbook/
   │  └─ reports/
   ├─ components/
   ├─ sw/                    # service worker tùy chỉnh (push, cache)
   └─ utils/                 # formatVND, dayjs, hằng số trạng thái
```

### Màn hình

Lịch hẹn (trang chủ) · POS · Khách hàng (danh sách + hồ sơ) · Dịch vụ/Sản phẩm · Kho · Nhân viên + hoa hồng · Sổ quỹ · Báo cáo · Cài đặt.

Mẹo POS: hỗ trợ phím tắt, tìm khách bằng số điện thoại, vì thu ngân thao tác rất nhiều lần mỗi ngày.

### Định tuyến theo đối tượng

- `/admin/*`: tối ưu desktop (quản lý, báo cáo, kho).
- `/staff/*`: tối ưu điện thoại (lịch cá nhân, check-in, hoa hồng).
- `/customer/*`, `/book`: tối ưu điện thoại (đặt lịch, thẻ, liệu trình).

---

## 7. Mobile bằng PWA

Dùng chính web ở trên, cài lên màn hình chính điện thoại ("Thêm vào màn hình chính").

- **Giao diện:** mobile-first; điện thoại dùng thanh tab dưới đáy, máy tính dùng menu bên trái.
- **PWA:** `vite-plugin-pwa` sinh `manifest.webmanifest` và service worker; cache giao diện tĩnh và dữ liệu đọc (lịch hôm nay).

| Nhu cầu | Cách làm trên web |
|---|---|
| Push nhắc lịch | Web Push (VAPID); backend dùng crate `web-push`; lưu `push_subscription` trong bảng `devices` |
| Chụp ảnh khách | `<input type="file" accept="image/*" capture="environment">`, nén ảnh rồi tải lên bằng presigned URL |
| Vân tay / FaceID | WebAuthn / passkey (`webauthn-rs`) |
| Đăng nhập OTP khách | Bảng `otp_codes` |
| Check-in ca làm | Gọi API, tùy chọn Geolocation (xin quyền) |
| Offline cho nhân viên | Service worker + IndexedDB; thao tác ghi xếp hàng và gửi lại kèm `Idempotency-Key` |

### Đã làm (bước 5)

- `vite-plugin-pwa` chế độ `injectManifest`: service worker tự viết (`web/src/sw.js`) gồm precache giao diện, điều hướng SPA khi offline, cache `NetworkFirst` (`spa-api`) cho dữ liệu đọc của lịch, nhân viên, dịch vụ, phòng và thông báo.
- Web Push: khóa VAPID trong `backend/.env`; app đăng ký qua `POST /devices`, hủy khi đăng xuất (`DELETE /devices`), thử bằng `POST /devices/test`. Khi app đang mở và được focus thì không hiện thông báo hệ thống (đã có toast qua WebSocket). Bấm thông báo mở đúng trang theo `payload.url`.
- Nhắc cài app và nhắc cập nhật phiên bản mới; icon `pwa-192/512`, `maskable`, `apple-touch-icon`, `badge-96`.
- Đăng xuất xóa cache `spa-api` để người dùng sau không thấy dữ liệu của người trước.
- Trang ca làm (lịch tuần, check-in/out, sao chép tuần trước), tài khoản và vai trò (ma trận quyền), đổi mật khẩu.
- **Chưa làm:** hàng đợi thao tác ghi khi offline (IndexedDB + `Idempotency-Key`).
- Push cần HTTPS hoặc `localhost`; điện thoại mở `http://<IP LAN>` sẽ không có service worker.

### Hạn chế cần biết

- Push trên iPhone chỉ chạy khi người dùng đã thêm app vào màn hình chính (iOS 16.4 trở lên) và xin quyền thông báo sau thao tác của người dùng. Nhắc lịch cho **khách** nên gửi qua **Zalo ZNS hoặc SMS**; Web Push chủ yếu dành cho nhân viên.
- Không có mặt trên App Store/Google Play.
- Máy in nhiệt Bluetooth/máy quét mã vạch hạn chế; quầy lễ tân dùng máy tính, in qua trình duyệt, máy quét USB hoạt động như bàn phím.

### Đường lui

Không phải làm lại gì: có thể bọc chính bản build Vite bằng **Capacitor** (app iOS/Android thật, thêm plugin push native, camera, sinh trắc học) hoặc **Tauri 2** (máy POS desktop).

---

## 8. Bảo mật & vận hành

- Mật khẩu hash bằng **argon2**. Access token ngắn (15 phút); web dùng refresh token trong cookie `HttpOnly`, refresh token xoay vòng theo thiết bị.
- **RBAC** theo `permissions` của vai trò, kiểm tra ở middleware. Mọi query luôn lọc theo `tenant_id` lấy từ token, không lấy từ request.
- OTP: lưu hash, hết hạn 5 phút, giới hạn số lần nhập sai và số lần gửi.
- **Ảnh tình trạng da là dữ liệu cá nhân nhạy cảm:** cần khách đồng ý rõ ràng (`photo_consent_at`), bucket riêng tư, chỉ truy cập qua presigned URL hết hạn nhanh.
- Sao lưu PostgreSQL hằng ngày (`pg_dump` hoặc WAL archiving), lưu ra nơi khác và thử khôi phục định kỳ.
- Deploy bằng Docker Compose: `api`, `postgres`, `nginx`, tùy chọn `redis`, `minio`.
- Log có cấu trúc bằng `tracing`, thêm health check `/healthz`.

---

## 9. Lộ trình triển khai

1. **Nền tảng backend:** migration, auth, phân quyền theo tenant/branch, CRUD khách hàng, dịch vụ, nhân viên.
2. **Lịch hẹn:** ràng buộc `EXCLUDE` chống trùng, API theo ngày/tuần, WebSocket.
3. **Web cốt lõi:** lịch hẹn + POS + thanh toán trong một transaction. Xong bước này spa đã dùng được (MVP).
4. **Mở rộng nghiệp vụ:** liệu trình, thẻ trả trước, kho + định mức, hoa hồng, sổ quỹ, báo cáo.
5. **PWA cho nhân viên:** giao diện mobile, check-in, hoa hồng, Web Push.
6. **Đặt lịch online cho khách:** giờ trống, nhắc lịch qua Zalo/SMS. *Đã làm:* trang `/book/<mã cửa hàng>`; khách chỉ nhập tên và số điện thoại, không xác thực OTP (quyết định 12/2026). Mỗi lịch có một mã quản lý ngẫu nhiên (lưu dạng hash) giữ trên máy khách để xem và hủy; mỗi số điện thoại tối đa 3 lịch online sắp tới; giờ trống theo giờ mở cửa và ca làm (bước 30 phút, đặt trước ít nhất 60 phút, tối đa 30 ngày); một nhân viên làm liền các dịch vụ đã chọn; khách tự hủy trước 2 giờ; tin nhắn OTP và nhắc lịch gửi qua webhook `SMS_WEBHOOK_URL` để nối với nhà cung cấp SMS/Zalo ZNS.
7. **Về sau:** đa chi nhánh nâng cao, Tauri cho máy POS, Capacitor nếu cần lên cửa hàng ứng dụng.

---

## 10. Thiết kế giao diện mobile

### 10.1 Thanh điều hướng dưới đáy (trái sang phải)

```
┌──────────────────────────────────────────────────┐
│                                                  │
│               (nội dung màn hình)                │
│                                                  │
├──────────────────────────────────────────────────┤
│                        ╭─────╮                   │
│ Tổng quan   Lịch dịch  │  +  │   Thông báo  Nhiều│
│             vụ         ╰─────╯   (badge số)  hơn │
└──────────────────────────────────────────────────┘
        nút + to, nổi lên giữa thanh, màu nhấn
```

| Vị trí | Mục | Ghi chú |
|---|---|---|
| 1 | **Tổng quan** | Dashboard |
| 2 | **Lịch dịch vụ** | Danh sách / Thời gian / Nhân viên |
| 3 (giữa) | **Nút + (nổi bật)** | Mở bottom sheet: *Thêm lịch hẹn*, *Thêm hóa đơn* |
| 4 | **Thông báo** | Có badge số chưa đọc, cập nhật realtime |
| 5 | **Nhiều hơn** | Danh sách menu mở rộng |

**Menu "Nhiều hơn"** (khai báo bằng cấu hình để thêm mục sau này không phải sửa giao diện, mỗi mục gắn quyền):

```js
// src/app/moreMenu.js
export const moreMenu = [
  { key: 'orders', label: 'Đơn hàng', path: '/orders', perm: 'invoice.view' },
  {
    key: 'reports', label: 'Báo cáo', perm: 'report.view',
    children: [
      { label: 'Báo cáo',  path: '/reports' },
      { label: 'Phân tích', path: '/analytics' },
      { label: 'Sổ quỹ',   path: '/cashbook' },
    ],
  },
  {
    key: 'staff', label: 'Nhân viên', perm: 'staff.view',
    children: [
      { label: 'Nhân viên',  path: '/staff' },
      { label: 'Bảng lương', path: '/payroll' },      // cần thêm bảng payroll ở giai đoạn sau
      { label: 'Hoa hồng',   path: '/commissions' },
    ],
  },
  // ... thêm mục mới ở đây
];
```

Chỉ hiển thị mục mà vai trò hiện tại có quyền (`permissions` của `roles`). Nhân viên thường có thể chỉ thấy Hoa hồng của chính mình.

### 10.2 Tổng quan (Dashboard)

```
┌ Tổng quan ───────────────────────────────┐
│ [Hôm nay ▾]  Hôm qua | 7 ngày | Tháng này | Tháng trước
│
│ ┌ Doanh thu thuần ┐ ┌ Thu chi ────────┐
│ │ 12.400.000 đ    │ │ Thu 13.100.000  │
│ │ ▲ 8% so kỳ trước│ │ Chi  1.250.000  │
│ └─────────────────┘ └─────────────────┘
│ ┌ Khách mới ──────┐ ┌ Khách cũ quay lại┐
│ │ 6               │ │ 14               │
│ └─────────────────┘ └──────────────────┘
│
│ Nhân viên      [Làm dịch vụ | Tư vấn bán]
│  Lan   18 dịch vụ    5.200.000
│  Hoa   14 dịch vụ    4.100.000
│
│ Lượng khách      [Theo giờ | Theo ngày | Theo thứ]
│  ▁▂▅▇▆▃▂  (biểu đồ cột)
│
│ Doanh thu thuần  [Theo giờ | Theo ngày | Theo thứ]
│  ▁▃▆▇▅▃▁  (biểu đồ cột/đường)
│
│ Phân tích kinh doanh   [Lượng khách | Doanh thu]
│  Kỳ này vs kỳ trước (đường chồng + % tăng giảm)
│
│ Top nhân viên    [Theo doanh thu | Theo số lượng | Theo hoa hồng]
│  1. Lan ... 2. Hoa ... 3. Mai ...
│
│ Top dịch vụ bán nhiều
│  1. Chăm sóc da cơ bản  (32 lượt)
└──────────────────────────────────────────┘
```

Ghi chú:

- Bộ chọn thời gian: **Hôm nay, Hôm qua, 7 ngày qua, Tháng này, Tháng trước** (máy chủ tính theo múi giờ chi nhánh).
- Yêu cầu của bạn ghi hai biểu đồ cuối là "theo ngày, theo ngày, theo thứ"; mình hiểu là **theo giờ, theo ngày, theo thứ** như biểu đồ lượng khách. Nếu khác thì chỉ cần đổi nhãn.
- Mỗi thẻ số có mũi tên so với **kỳ trước có độ dài bằng nhau** (ví dụ hôm nay so với hôm qua, tháng này so với cùng số ngày của tháng trước).
- Gọi một endpoint `GET /dashboard?range=` trả các thẻ số + top; các biểu đồ có tab (giờ/ngày/thứ) gọi riêng khi người dùng đổi tab, để màn hình đầu tải nhanh.
- Giao diện dùng Recharts trong khung cuộn dọc; thẻ số dạng lưới 2 cột.

### 10.3 Lịch dịch vụ

```
┌ Lịch dịch vụ ────────────────────────────┐
│ [12/12 – 12/12 ▾]  [Nhân viên: Tất cả ▾]  [Lọc (2)]
│ ┌ Danh sách ┬ Thời gian ┬ Nhân viên ┐
│
│ (nội dung theo tab)
└──────────────────────────────────────────┘
```

**Bộ lọc**

- **Từ ngày – đến ngày:** `CalendarPicker` chế độ chọn khoảng (range), mặc định hôm nay.
- **Nhân viên:** bottom sheet có ô *Chọn tất cả* và checkbox từng người.
- **Lọc:** bottom sheet có hai nhóm chip chọn nhiều:
  - *Trạng thái khách:* Đã đặt, Đã xác nhận, Đã đến, Đang làm, Hoàn thành, Đã hủy, Không đến.
  - *Trạng thái thanh toán:* Chưa thanh toán, Thanh toán một phần, Đã thanh toán.
- Nút Lọc hiện số bộ lọc đang bật; có nút *Xóa lọc*.

**Ba kiểu hiển thị**

| Tab | Hiển thị |
|---|---|
| **Danh sách** | Nhóm theo ngày. Mỗi thẻ: khung giờ, tên + số điện thoại khách, các dịch vụ (kèm tên nhân viên), nhãn trạng thái khách, nhãn thanh toán, tổng tiền. Vuốt thẻ để: Xác nhận, Đã đến, Thanh toán, Hủy. Tải thêm bằng cuộn vô hạn (cursor). |
| **Thời gian (theo giờ)** | Một ngày dọc theo trục giờ bên trái; mỗi dịch vụ là một khối màu theo trạng thái. Chạm khối để xem chi tiết; nhấn giữ vào ô trống để tạo lịch với giờ điền sẵn. Có dải chọn ngày ở trên khi khoảng chọn dài hơn một ngày. |
| **Nhân viên (theo nhân viên)** | Mỗi nhân viên một cột, cuộn ngang, tiêu đề và cột giờ cố định (sticky). Khối là từng dịch vụ của nhân viên đó, thấy ngay ai rảnh giờ nào. Giai đoạn sau có thể thêm kéo thả để đổi giờ/đổi người. |

Hai tab Thời gian và Nhân viên hiển thị **một ngày** mỗi lần (chọn ngày bằng dải ngày ở trên), vì màn hình điện thoại hẹp.

Chi tiết một lịch hẹn mở dạng màn hình riêng: thông tin khách, danh sách dịch vụ (nhân viên, giờ, giá), trạng thái, nút *Thanh toán*, *Đổi giờ*, *Hủy*.

### 10.4 Nút + ở giữa

Bấm nút mở bottom sheet hai lựa chọn: **Thêm lịch hẹn** và **Thêm hóa đơn**. Nút luôn nổi lên so với thanh tab, màu nhấn của thương hiệu, kích thước lớn hơn các tab khác (khoảng 56 px), có vùng chạm rộng.

### 10.5 Thêm lịch hẹn

Một lịch hẹn gồm **khách hàng, thời gian, danh sách dịch vụ**, mỗi dịch vụ có **nhân viên làm và lịch làm riêng**.

```
┌ Thêm lịch hẹn ───────────────────────────┐
│ Khách hàng    [ Tìm theo tên / SĐT ▾ ]  (+ Khách mới)
│ Ngày          [ 12/12/2026 ]   Giờ bắt đầu [ 09:00 ]
│
│ Dịch vụ
│ ┌──────────────────────────────────────┐
│ │ 1. Chăm sóc da cơ bản          450.000│
│ │    Nhân viên làm:  Lan  ▾   (rảnh)    │
│ │    Giờ làm:        09:00 – 10:00      │
│ │    Phòng:          Phòng 2 ▾          │
│ │    Tư vấn bán:     Hoa ▾              │
│ ├──────────────────────────────────────┤
│ │ 2. Massage mặt                 250.000│
│ │    Nhân viên làm:  Mai ▾              │
│ │    Giờ làm:        10:00 – 10:30      │
│ └──────────────────────────────────────┘
│ [ + Thêm dịch vụ ]
│
│ Ghi chú  [                          ]
│ Tổng: 2 dịch vụ · 90 phút · 700.000 đ
│ [        Lưu lịch hẹn        ]
└──────────────────────────────────────────┘
```

**Quy tắc**

- Chọn dịch vụ thì **giờ kết thúc = giờ bắt đầu + thời lượng dịch vụ**. Dịch vụ tiếp theo mặc định **nối tiếp** dịch vụ trước, nhưng người dùng sửa được (ví dụ hai nhân viên làm song song).
- Danh sách nhân viên trong từng dòng hiển thị trạng thái **Rảnh / Bận** theo khung giờ của dòng đó.
- Giá lấy từ danh mục dịch vụ; chỉ người có quyền mới được sửa giá.
- Người **tư vấn bán** mặc định là nhân viên đang đăng nhập (nếu là nhân viên), có thể đổi hoặc để trống.
- Nếu trùng giờ (ràng buộc `EXCLUDE` trong Postgres), API trả `409` kèm dòng dịch vụ bị trùng; app tô đỏ dòng đó và gợi ý giờ trống gần nhất.

**Dữ liệu gửi lên**

```json
POST /appointments
{
  "branch_id": "…",
  "customer_id": "…",
  "source": "walk_in",
  "note": "Khách da nhạy cảm",
  "items": [
    { "service_id": "…", "staff_id": "…", "seller_staff_id": "…",
      "room_id": "…", "starts_at": "2026-12-12T09:00:00+07:00",
      "ends_at":   "2026-12-12T10:00:00+07:00" },
    { "service_id": "…", "staff_id": "…",
      "starts_at": "2026-12-12T10:00:00+07:00",
      "ends_at":   "2026-12-12T10:30:00+07:00" }
  ]
}
```

Backend tạo `appointments` + `appointment_items` trong một transaction, tính `starts_at/ends_at` bao ngoài, chụp giá từng dịch vụ. Gửi kèm `Idempotency-Key` để bấm lưu hai lần không tạo trùng.

Hỗ trợ giao diện: `GET /staff/availability?starts_at=&ends_at=&service_id=` trả danh sách nhân viên rảnh trong khung giờ.

### 10.6 Thêm hóa đơn

Mở từ nút + (khách vãng lai hoặc khách có sẵn) hoặc từ nút *Thanh toán* của một lịch hẹn (các dịch vụ được điền sẵn).

1. Chọn khách (không bắt buộc với khách vãng lai).
2. Thêm dòng: dịch vụ, sản phẩm, gói liệu trình hoặc nạp thẻ. Mỗi dòng chọn **nhân viên làm** và **nhân viên tư vấn bán**.
3. Giảm giá theo dòng hoặc cả hóa đơn.
4. Thanh toán: có thể chia nhiều hình thức (tiền mặt, chuyển khoản, thẻ, ví…); nếu khách có gói/thẻ còn buổi thì gợi ý trừ gói.
5. Xác nhận: backend chạy transaction thanh toán (mục 4), cập nhật trạng thái lịch hẹn, hoa hồng, kho, sổ quỹ.

### 10.7 Thông báo

- Danh sách theo thời gian, nhóm *Hôm nay / Trước đó*, có chấm xanh cho chưa đọc, nút *Đánh dấu tất cả đã đọc*.
- Loại thông báo: lịch hẹn mới (kể cả đặt online), lịch sắp đến, khách hủy/đổi lịch, tồn kho thấp, nhắc đóng ca.
- Bấm vào thông báo mở thẳng màn hình liên quan (deep link tới chi tiết lịch hẹn).
- Badge số trên tab cập nhật qua WebSocket khi app đang mở, và qua Web Push khi app đóng (nhân viên).

### 10.8 Gợi ý kỹ thuật cho phần giao diện

| Thành phần | Gợi ý |
|---|---|
| Thanh tab + bottom sheet + chọn ngày khoảng | `antd-mobile`: `TabBar`, `Popup`, `CalendarPicker`, `Checkbox`, `SwipeAction`, `InfiniteScroll` |
| Biểu đồ | Recharts |
| Lịch dạng thời gian / theo nhân viên | Tự dựng bằng CSS grid (trục giờ + cột nhân viên) cho gọn trên điện thoại; trên desktop dùng thư viện lịch ở mục 6 |
| Trạng thái bộ lọc, giỏ hóa đơn nháp | Zustand; lưu bộ lọc vào query string để chia sẻ và giữ khi tải lại |
| Dữ liệu từ server | TanStack Query, `staleTime` ngắn cho lịch (30 giây), invalidate khi nhận sự kiện WebSocket |
| Bố cục | Mobile-first, thanh tab chỉ hiện ở màn hình hẹp; desktop dùng menu bên trái với cùng danh mục mục |
| Vùng an toàn iPhone | `padding-bottom: env(safe-area-inset-bottom)` cho thanh tab |

---

## 11. Quy tắc hoa hồng

Mỗi dịch vụ có **mức hoa hồng riêng**, tách làm hai vai trò:

| Vai trò | Người nhận | Cấu hình mặc định |
|---|---|---|
| `perform` | Nhân viên **làm dịch vụ** (`staff_id` của dòng) | `services.perform_comm_*` |
| `sell` | Nhân viên **tư vấn bán** (`seller_staff_id` của dòng) | `services.sell_comm_*` |

Mỗi loại có thể là **phần trăm** (đơn vị 0,01%, ví dụ `1500` là 15%) hoặc **số tiền cố định**.

**Thứ tự áp mức hoa hồng**

1. Nếu có bản ghi trong `staff_service_commissions` cho đúng nhân viên + dịch vụ thì dùng mức đó (ví dụ nhân viên cấp cao có mức khác).
2. Nếu không thì dùng mức mặc định của dịch vụ.

**Tính tiền**

- Hoa hồng phần trăm tính trên `line_total` sau giảm giá của dòng (giảm giá cả hóa đơn phải được phân bổ về từng dòng khi lưu).
- Mỗi lần thanh toán, ghi vào `commissions` kèm `rate_type`, `rate_value`, `base_amount` **chụp lại tại thời điểm đó**, nên đổi mức hoa hồng sau này không làm sai số cũ.
- Hóa đơn bị `void` thì tạo bản ghi hoa hồng âm để đảo.
- Báo cáo hoa hồng theo nhân viên, theo tháng, tách *làm* và *tư vấn bán*, lấy từ `commissions`.

**Cần bạn chốt quy tắc nghiệp vụ** (thiết kế đang chọn mặc định ghi bên dưới, dễ đổi):

- *Dịch vụ trừ từ gói liệu trình:* mặc định tính hoa hồng **làm dịch vụ** cho người làm, dựa trên giá quy đổi mỗi buổi (giá gói chia số buổi); hoa hồng **tư vấn bán** tính một lần lúc bán gói.
- *Chia hoa hồng khi hai nhân viên cùng làm một dịch vụ:* mặc định mỗi dòng một người làm; nếu cần chia tỷ lệ thì tách thành hai dòng.

---

## 12. Định nghĩa số liệu cho Dashboard

Tất cả tính theo **múi giờ của chi nhánh** (`branches.timezone`) và loại hóa đơn `void`.

| Số liệu | Định nghĩa |
|---|---|
| Doanh thu thuần | Tổng `invoice_items.line_total` (đã phân bổ giảm giá), **không tính** dòng nạp ví (`topup`) và dòng đã trừ từ gói (`paid_by_package_id` không rỗng), vì gói đã được ghi nhận doanh thu khi bán |
| Thu | Tổng `cash_entries` loại `in` (mọi hình thức thanh toán thật, không gồm thanh toán bằng ví) |
| Chi | Tổng `cash_entries` loại `out` |
| Khách mới | Khách có `first_visit_at` (lần đầu thanh toán) nằm trong kỳ |
| Khách cũ quay lại | Khách có hóa đơn trong kỳ nhưng `first_visit_at` trước đầu kỳ |
| Nhân viên làm dịch vụ | Số dòng và doanh thu theo `invoice_items.staff_id` |
| Nhân viên tư vấn bán | Số dòng và doanh thu theo `invoice_items.seller_staff_id` |
| Lượng khách | Số khách khác nhau có hóa đơn, nhóm theo giờ / ngày / thứ |
| Top nhân viên | Xếp hạng theo doanh thu, số lượng dịch vụ, hoặc tổng hoa hồng (`commissions.amount`), lọc theo vai trò làm hoặc bán |
| Top dịch vụ | Số lượt dòng `item_type = 'service'` bán nhiều nhất (tính cả lượt dùng từ gói) |

Truy vấn ví dụ:

```sql
-- Doanh thu thuần theo ngày
SELECT date_trunc('day', i.created_at AT TIME ZONE b.timezone) AS day,
       SUM(ii.line_total) AS net_revenue
FROM invoice_items ii
JOIN invoices i ON i.id = ii.invoice_id AND i.status <> 'void'
JOIN branches b ON b.id = i.branch_id
WHERE i.branch_id = $1
  AND i.created_at >= $2 AND i.created_at < $3
  AND ii.item_type <> 'topup'
  AND ii.paid_by_package_id IS NULL
GROUP BY 1 ORDER BY 1;

-- Khách mới
SELECT count(*) FROM customers
WHERE tenant_id = $1 AND first_visit_at >= $2 AND first_visit_at < $3;

-- Khách cũ quay lại
SELECT count(DISTINCT i.customer_id)
FROM invoices i JOIN customers c ON c.id = i.customer_id
WHERE i.branch_id = $1 AND i.status <> 'void'
  AND i.created_at >= $2 AND i.created_at < $3
  AND c.first_visit_at < $2;

-- Lượng khách theo thứ trong tuần (1 = thứ Hai … 7 = Chủ nhật)
SELECT extract(isodow FROM i.created_at AT TIME ZONE b.timezone) AS weekday,
       count(DISTINCT i.customer_id) AS customers
FROM invoices i JOIN branches b ON b.id = i.branch_id
WHERE i.branch_id = $1 AND i.status <> 'void'
  AND i.created_at >= $2 AND i.created_at < $3
GROUP BY 1 ORDER BY 1;

-- Top nhân viên theo hoa hồng (role = 'perform' hoặc 'sell')
SELECT c.staff_id, sum(c.amount) AS total_commission
FROM commissions c
JOIN invoice_items ii ON ii.id = c.invoice_item_id
JOIN invoices i ON i.id = ii.invoice_id AND i.status <> 'void'
WHERE i.branch_id = $1 AND c.role = $4
  AND i.created_at >= $2 AND i.created_at < $3
GROUP BY 1 ORDER BY 2 DESC LIMIT 10;
```

**Hiệu năng:** đánh index `invoices (branch_id, created_at)` (đã có), cache kết quả dashboard 30–60 giây (bộ nhớ trong hoặc Redis), và khi dữ liệu lớn thì tạo bảng tổng hợp theo ngày cập nhật bằng job nền.

---

## 13. Khởi tạo nhanh

```bash
# backend
cargo new backend
cd backend
cargo add axum tokio --features tokio/full
cargo add sqlx --features runtime-tokio,tls-rustls,postgres,uuid,time,migrate
cargo add serde --features derive
cargo add serde_json tower-http tracing tracing-subscriber uuid jsonwebtoken argon2 dotenvy
cd ..

# web
npm create vite@latest web -- --template react
cd web
npm i antd @tanstack/react-query react-router-dom axios dayjs zustand \
      @fullcalendar/react @fullcalendar/daygrid @fullcalendar/timegrid \
      @fullcalendar/interaction recharts
npm i -D vite-plugin-pwa
```
