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
  commission_type text NOT NULL DEFAULT 'percent'
    CHECK (commission_type IN ('percent','fixed')),
  commission_value bigint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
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
  staff_id uuid REFERENCES staff(id),
  room_id uuid REFERENCES rooms(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked','confirmed','arrived','in_service',
                      'done','cancelled','no_show')),
  source text,                              -- gọi điện, Zalo, web, tại quầy
  note text,
  invoice_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  -- Một nhân viên không thể có 2 lịch chồng nhau (trừ lịch đã huỷ)
  EXCLUDE USING gist (
    staff_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status NOT IN ('cancelled','no_show') AND staff_id IS NOT NULL),
  -- Một phòng/giường cũng vậy
  EXCLUDE USING gist (
    room_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status NOT IN ('cancelled','no_show') AND room_id IS NOT NULL)
);
CREATE INDEX ON appointments (branch_id, starts_at);

CREATE TABLE appointment_items (
  id uuid PRIMARY KEY,
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES services(id),
  staff_id uuid REFERENCES staff(id),
  price bigint NOT NULL
);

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
  staff_id uuid REFERENCES staff(id),       -- người thực hiện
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
  amount bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cash_entries (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES branches(id),
  kind text NOT NULL CHECK (kind IN ('in','out')),
  amount bigint NOT NULL,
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
