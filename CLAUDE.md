# CLAUDE.md

This file guides Claude Code (claude.ai/code) when it works in this repository.

## Project state

The design document [thiet-ke-ung-dung-quan-ly-spa_1.md](thiet-ke-ung-dung-quan-ly-spa_1.md), written in Vietnamese, specifies a multi-tenant spa management app (appointments, POS, CRM, treatment packages, prepaid wallet, inventory, staff commissions, cashbook, reports, online booking).

Implemented so far, all in `backend/`:
- Roadmap step 1: the schema migration, staff auth, permission checks, and CRUD for branches, customers, categories, services and staff.
- Roadmap step 2: rooms, appointments, and the realtime calendar WebSocket.
- Roadmap step 3: invoices/POS checkout in `backend/`, plus the `web/` app (login, calendar, POS, invoices, and management pages for customers, services, staff and rooms).
- Roadmap step 4: products and stock (receipts, stocktakes, service materials), treatment packages, prepaid wallet, cash book, commissions and reports, in both `backend/` and `web/`.
- Design v2 (the doc's §10–§12): per-item scheduling, perform/sell commissions with per-staff overrides, invoice discount allocated to lines, cash book by payment method, `/dashboard*` and `/notifications` endpoints. Backend, the desktop pages and the §10 mobile UI (bottom tabs, dashboard, schedule, notifications, "more" menu) are done. The PWA (manifest, icons, service worker with Web Push and a read cache, install and update prompts) is done too. Admin pages for accounts, roles and shifts are done too, plus payroll with Excel export. Step 5 lacks only the offline write queue.
- Roadmap step 6: online booking for customers (`/book/<tenant_id>`): booking with name and phone (no verification), free slots, viewing and cancelling bookings made from the same device, SMS reminders through a webhook, and the shop's settings page.

That document is the source of truth. Read the relevant section before you implement anything, and update it if a decision changes. Its sections:
- §2 architecture and key decisions
- §3 full PostgreSQL schema
- §4 backend layout and the payment transaction
- §5 REST API
- §6 frontend layout
- §7 PWA
- §8 security
- §9 build order
- §10 mobile UI (bottom tabs, dashboard, schedule, add appointment/invoice, notifications)
- §11 commission rules
- §12 dashboard metric definitions
- §13 scaffold commands

## Planned stack and layout

- `backend/`: Rust with Axum, Tokio and SQLx (Postgres). The design calls for compile-time-checked queries; the code uses runtime-checked queries for now (see conventions below). Migrations live in `backend/migrations/`.
- `web/`: Vite and React in **JavaScript, not TypeScript**. It uses TanStack Query, Zustand, Ant Design, React Router, `vite-plugin-pwa` and dayjs.
- Deployment: Docker Compose with `api`, `postgres` and `nginx`, plus optional `redis` and `minio`.

## Commands (backend)

Run these from `backend/`. Copy `.env.example` to `.env` first. `docker compose up -d` at the repo root starts Postgres 17.

```bash
cargo build
cargo test                      # unit tests only; none need a database
cargo test util::tests          # one test module
cargo clippy --all-targets
cargo run                       # applies migrations on startup, serves on BIND_ADDR
cargo run -- create-admin "<tenant>" <username> <password> ["<branch>"]   # bootstrap; prints tenant_id
```

On this dev machine, Postgres is a native PostgreSQL 18 Windows service on port 5432, not Docker. Its `psql` is at `C:\Program Files\PostgreSQL\18\bin\psql.exe`. XAMPP's Apache holds port 8080, so the local `.env` uses `BIND_ADDR=0.0.0.0:8088`. Stopping a background `cargo run` or `backend.exe` task may stop only the shell: check for `backend.exe` (`Get-Process backend`) before restarting, or start it with `exec`. Node 22 (built-in `fetch` and `WebSocket`) works well for scripted API and WebSocket tests. When testing with curl from Git Bash, send Vietnamese text with `--data-binary @file.json`, because command-line arguments are converted to ANSI and the diacritics become `?`.

Migrations are embedded with `sqlx::migrate!` and run at startup. sqlx-cli is not required. `0001_init.sql` is the original §3 schema. `0002_step4.sql` adds commission and `is_active` columns to `products`, `voided_at` to `customer_packages` and `package_usages`, `total` to `customer_package_balances`, `created_by` to `cash_entries` and `wallet_transactions`, and indexes. `0003_step5.sql` adds staff shifts, devices and notifications support. `0005_online_booking.sql` adds `branches.open_time/close_time/online_booking`, `services.online_booking`, `staff.online_booking`, `otp_codes.tenant_id/created_at` and `appointments.customer_reminded_at`. `0006_guest_booking.sql` adds `appointments.manage_token_hash`. `0004_design_v2.sql` moves scheduling to `appointment_items` (drops `appointments.staff_id/room_id`), renames commission columns to `perform_comm_*`/`sell_comm_*` (percent ×100), and adds `staff_service_commissions`, `payment_status`, `first_visit_at`, `order_discount`, `customer_packages.price`, `commissions.role/base_amount/rate_*` and `cash_entries.method`. Never edit an applied migration: add `0005_...sql` instead.

The D: drive is nearly full. Build with `CARGO_INCREMENTAL=0` and delete `backend/target/debug/incremental` if linking fails with "no space on device".

The server runs migrations only when it starts, so a new migration needs a rebuilt binary and a restart. `cargo build` fails with "Access is denied" while `backend.exe` is running: stop it first, or the old binary keeps serving and new routes return 404.

## Backend code conventions (as built)

- **SQL is checked at runtime.** Queries use `sqlx::query_as` with `#[derive(sqlx::FromRow)]`, not the `query!` macros, so the crate builds without a database. sqlx 0.9 rejects SQL strings built at runtime. Use the `sqlf!` macro (`util.rs`), which wraps `format!` in `AssertSqlSafe`, and interpolate only constants such as the `COLS` lists. Every value goes through `.bind()`.
- **PATCH** bodies use `Option<Option<T>>` with `util::double_option` (absent = unchanged, `null` = clear). Updates are built with `QueryBuilder`.
- **Tenant ownership of referenced ids:** a foreign key does not prove that a row belongs to the caller's tenant. Before storing any id taken from a request body, check it with `modules::ensure_owned` or an equivalent tenant-scoped query, as catalog does for `category_id`.
- **Permissions:** handlers call `user.require("<module>.<action>")`. `*` and `<module>.*` act as wildcards. Permissions in use so far: `customer.{view,create,update,delete}`, `service.{view,manage}`, `staff.{view,manage}` (`manage` also covers roles, accounts and shifts: `/roles`, `/accounts`, `/staff/{id}/account`, `/shifts` writes), `branch.manage` (which also covers rooms), `appointment.{view,create,update,price}` (`price` = override a service price when booking), `invoice.{view,create,void}`, `inventory.{view,manage}`, `cashbook.{view,manage}`, `report.view`, `payroll.view`. Products and packages are catalog items and use `service.{view,manage}`. `staff.base_salary` is returned only to callers with `staff.manage`. `GET /staff` also accepts `appointment.view` (booking needs the performers), with `phone` removed for callers without `staff.view`.
- **Extractors:** in handlers, use `crate::extract::{Json, Path, Query}`, not the axum types. Their rejections become `AppError`, so malformed input also gets the JSON error body. Their `Json` also serves as the response type.
- **Errors:** handlers return `AppResult<T>`. `TooManyRequests` (429) and `Unavailable` (503) exist for OTP limits and SMS failures. A `sqlx::Error` maps automatically: 23505 → 409, 23P01 (EXCLUDE) → 409, 23503 and 23514 → 400, RowNotFound → 404. The response body is `{"error":{"code","message"}}`.
- **Auth:**
  - Login takes `tenant_id` + `username` + `password`, because usernames are unique only within a tenant.
  - The refresh token is an opaque value, stored as a SHA-256 hash, in the `spa_rt` cookie (`HttpOnly; SameSite=Strict; Path=/v1/auth`).
  - Each refresh rotates the token. Reusing a revoked token revokes all of that user's sessions.
  - Permissions are embedded in the JWT, so role changes take effect at the next refresh (at most 15 minutes).
  - Customers sign in by OTP (`auth/customer.rs`): `POST /auth/otp/request` (`{tenant_id, phone}`, 202; one code a minute and five an hour per phone, 429 otherwise) and `/auth/otp/verify` (`{tenant_id, phone, code, full_name}`; the name is required only for a phone new to the shop, which creates the customer with source `online`). Codes are 6 digits, keyed SHA-256 with `JWT_SECRET`, valid 5 minutes, 5 guesses, only the newest works. Phones are normalised to `0xxxxxxxxx` (`normalize_vn_phone`) and matched against `0…`, `+84…` and `84…` forms.
  - Customer JWTs have `typ: "customer"` and `sub` = customer id; `CurrentUser` and the WebSocket refuse them, and `CurrentCustomer` refuses staff tokens. Their refresh token is in its own cookie `spa_crt` (`Path=/v1/auth/customer`), rotated by `/auth/customer/refresh`, which also returns `customer` and `tenant_id`.
- **Appointments** (`modules/appointment`):
  - An appointment has items; each item has its own `staff_id` (performer), `seller_staff_id`, `room_id`, `starts_at`/`ends_at`, `price` and `blocks_slot`. `appointments.starts_at/ends_at` is the span of its items, recomputed by `repo::refresh_span`.
  - Writes run in one transaction. Updates `SELECT ... FOR UPDATE` the appointment first. A new item without times follows the previous one.
  - Overlaps are rejected by the EXCLUDE constraints on `appointment_items` (staff and room, only where `blocks_slot`). Ranges are `[)`, so back-to-back bookings are allowed. `service::check_slots` pre-checks and returns 409 with `details: {item_index, item_id, field, suggested_starts_at}`; validation errors on an item return 400 with `item_index`.
  - Cancel and `no_show` set `blocks_slot = false`, freeing the slots.
  - `PATCH /appointments/{id}` with `items` diffs by item id (update, insert, delete). `starts_at` alone shifts every item. `PATCH /appointments/{id}/items/{item_id}` moves one item (calendar drag); moving only `starts_at` keeps its duration.
  - `GET /staff/availability` returns each staff member's `free`/`busy_until` for a window.
  - Staff and rooms must belong to the appointment's branch. `branch_id` cannot change.
  - Status flow: `booked → confirmed → arrived → in_service → done`. `booked` and `confirmed` can also become `cancelled` or `no_show`; `arrived` can become `cancelled`. Changes are checked in `check_transition`. Once `done`, `cancelled` or `no_show`, only the note can change.
  - Items copy the service price when added; a different `price` needs `appointment.price`.
  - `POST /appointments` accepts an `Idempotency-Key` (`src/idem.rs`, shared with invoices).
  - Creating, moving and cancelling notify each affected staff member (`push::notify_appointment`).
- **Invoices** (`modules/invoice/service.rs`):
  - Creating an invoice, adding payments and voiding each run in one transaction, which also writes items (name and price snapshot), payments, commissions, cash entries, the appointment's `done` status and `invoice_id`, loyalty points, and `audit_logs`.
  - Invoice codes are `HD-000001` per tenant, generated under `pg_advisory_xact_lock`.
  - Commissions (§11) have a `role`: `perform` goes to the line's `staff_id`, `sell` to its `seller_staff_id`. Rates come from `staff_service_commissions` first, then the service (`perform_comm_*`, `sell_comm_*`). Products and packages earn only `sell` (to `seller_staff_id`, else `staff_id`). Percent values are in 0.01 % (1500 = 15 %). Each row stores `base_amount`, `rate_type`, `rate_value`.
  - The invoice-level discount is allocated to the lines (`order_discount`, largest remainder, top-ups excluded). `line_total` is net of it, and commissions are computed on it.
  - A service line with `appointment_item_id` is billed at the booked item price.
  - Points: `total / VND_PER_POINT` (10 000), added once the invoice is fully paid; `customers.first_visit_at` is set then too (recomputed on void).
  - Every non-wallet payment writes a cash book entry with its `method`. The appointment's `payment_status` follows the invoice.
  - Voiding never deletes anything. It writes negative commissions and a cash `out` entry for cash received, takes the points back, and sets the appointment back to `in_service` with `invoice_id = NULL`.
  - `POST /invoices` and `/invoices/{id}/payments` accept an `Idempotency-Key` header. The key is stored as `<user_id>:<key>` in `idempotency_keys` inside the same transaction, and a repeated key returns the stored response.
  - Line `item_type` is `service`, `product`, `package` or `topup`. `service_id` is accepted as an alias of `ref_id`.
    - A service line with `customer_package_id` uses package sessions: its price is 0, and the performer earns on the session value (`customer_packages.price` ÷ total sessions). The package's sell commission is paid once, when it is sold.
    - A `package` line (qty 1) creates `customer_packages` plus balances, with `expires_at` = now + `validity_days`.
    - A `topup` line takes `amount` and credits the wallet at once. An invoice with a top-up must be paid in full, and not from the wallet.
    - Packages and top-ups need a customer.
  - Sessions are deducted with a conditional `UPDATE ... WHERE remaining >= qty` that also checks the owner, expiry and `voided_at`. Wallet payments use `UPDATE ... WHERE wallet_balance >= amount`. If no row is updated, the request fails with 409.
  - Stock moves through `invoice::repo::move_stock`, which writes `stock_movements` and upserts `stock_levels` in the same transaction. Products sold move with reason `sale`, service materials with `service_use`. Stock may go negative: sales are never blocked by it.
  - Quantities are handled in thousandths as `i64` (`$n::numeric / 1000` in SQL, `inventory::to_milli` for input), so fractional material quantities stay exact.
  - Points use the invoice total minus top-up lines.
  - Void is refused (409) if a package sold on the invoice has been used, or if the topped-up credit has already been spent. Otherwise it also refunds wallet payments, returns package sessions (setting `package_usages.voided_at`), marks the packages sold as void, and reverses the stock movements (`ref_type = 'invoice_void'`).
- **Inventory** (`modules/inventory`): products CRUD, `GET/PUT /services/{id}/materials`, `/inventory/levels|movements|receipts|adjust`.
  - A receipt (`ref_type = 'receipt'`) sets each product's `cost_price` to the last unit cost. With `pay_cash`, it also writes a cash `out` entry.
  - A stocktake (`ref_type = 'stocktake'`) locks each `stock_levels` row and books the difference.
- **Packages and wallet** (`modules/package`): package templates (changes affect future sales only), `GET /customers/{id}/packages` (status `active|expired|used_up|void`), and `GET /customers/{id}/wallet`.
- **Cash book** (`modules/cashbook.rs`): `GET /cashbook` returns opening balance, totals, `by_method` and entries for a branch and range, optionally one `method`. `POST /cashbook` adds a manual entry (method defaults to cash). Entries are never edited.
- **Dashboard** (`modules/dashboard.rs`, `report.view`): `/dashboard?range=today|yesterday|last7|this_month|last_month` with current/previous values, plus `/dashboard/traffic|revenue?group=hour|day|weekday`, `/dashboard/top-staff`, `/dashboard/top-services`. Periods are computed in SQL in the branch timezone.
- **Notifications** (`modules/notification.rs`): list, unread count, mark read, read all. `push.rs` always stores the notification and emits a `notification` WebSocket event to that user; Web Push is sent only when VAPID keys are set. `jobs.rs` reminds staff before each item and at shift end.
- **Payroll** (`modules/payroll.rs`, `payroll.view`): `GET /payroll?branch_id=&month=YYYY-MM` returns per staff member of the branch `base_salary`, `work_days` (local dates with a checked-in shift), `revenue`, `perform`, `sell`, `commission` and `total` (base + commission). `GET /payroll/lines` (optional `staff_id`) returns the commission lines with customer code and name, `revenue` (line total, 0 for a package session, negative on a void's reversing line), `base_amount`, rate and amount. Nothing is stored.
- **Online booking** (`modules/public_booking.rs`):
  - Public: `GET /public/{tenant_id}/info` (branches, services and staff with `online_booking`, no salaries or phones) and `/public/{tenant_id}/slots?branch_id&date&service_ids&staff_id`.
  - Free times: inside the branch's `open_time`–`close_time`, every 30 minutes, from 60 minutes from now, up to 30 days ahead. If the branch has any shift that day, only staff on shift count, within their shift; otherwise all staff with `online_booking`. One staff member does all chosen services back to back; the least booked free one is picked.
  - Guest booking (what the site uses; no OTP): `POST /public/{tenant_id}/appointments` (`{branch_id, service_ids, starts_at, staff_id?, note?, full_name, phone}`, `Idempotency-Key`). The customer with that phone (any `0…`/`+84…`/`84…` form) is reused, else created with source `online`; if the typed name differs from the record, `Người đặt: <name>` is prepended to the note. At most 3 upcoming online bookings per customer (429). The answer has `manage_token` (32 random bytes, hex; only on the 201, never on an idempotent replay), stored as SHA-256 in `appointments.manage_token_hash`. `GET /public/{tenant_id}/appointments/{id}` and `POST …/{id}/cancel` take it in the `X-Booking-Token` header; a missing or wrong token gives 404. Cancel rules are the same as below (`cancel_as`).
  - Customer (`CurrentCustomer`, OTP session; kept in the API but not used by the site): `GET /customer/me|appointments|packages|history`, `POST /customer/appointments` (`{branch_id, service_ids, starts_at, staff_id?, note?}`, `Idempotency-Key` checked before the slot), `PATCH /customer/appointments/{id}` with `{"status":"cancelled"}` only, until 2 hours before. Booking goes through `appointment::service::create_online` (`created_by` NULL, source `online`), so the EXCLUDE constraints still apply; a race gives 409.
  - Bookings and cancellations notify users whose role has `*`, `appointment.*` or `appointment.update` (`notify_desk`), plus the performers.
  - `PATCH /branches/{id}` (`branch.manage`) edits name, address, phone, hours (`HH:MM`) and `online_booking`. Services and staff take `online_booking` in their PATCH.
- **SMS** (`sms.rs`): reminders (and OTP codes, if the OTP endpoints are used) are POSTed as `{"to","text","kind"}` to `SMS_WEBHOOK_URL` (bearer `SMS_WEBHOOK_TOKEN`); without it they are only logged (warn level, target `sms`), which is how tests read the code. Texts are unaccented ASCII. `jobs.rs` texts each customer once about an appointment 1–24 hours away that was booked over 2 hours earlier, and stores it in `notifications` (`customer_id`, channel `sms`).
- **Commission overrides** (`modules/commission_rate.rs`): `GET/PUT /services/{id}/staff-commissions`, `GET /staff/{id}/service-commissions`.
- **Reports** (`modules/report.rs`):
  - `/reports/summary|items|staff|debts` and `/staff/{id}/commissions`.
  - Sales figures exclude void invoices. Collected money is counted by payment time.
  - Commissions are counted by the date they were booked, so a void's negative entries land in the month of the void. The staff report splits perform and sell; `/staff/{id}/commissions?month=YYYY-MM` returns `{perform, sell, total, lines}`.
  - Days are cut in the branch timezone. A range may cover at most 400 days.
- **Accounts** (`modules/account.rs`, `auth/mod.rs`): `DELETE /roles/{id}` only when no account uses it (409) and never for the owner role (`*`). `POST /auth/password` checks the current password and revokes every other refresh token, keeping the one in the request's cookie. Resetting a password or locking an account via `PATCH /staff/{id}/account` revokes all of that user's sessions.
- **Realtime** (`realtime.rs`): the protocol is documented at the top of that file. The client authenticates with its first message, and the server closes with 4001 when the token expires or 4003 when authentication fails. Services call `hub.appointment(...)` *after* commit. The broadcast channel lives in this process only, so running more than one API instance needs LISTEN/NOTIFY or Redis.
- **Crate versions are newer than older docs describe:** axum 0.8 (`/{id}` path syntax), sqlx 0.9, jsonwebtoken 12 (`from_secret` returns `Result`, needs the `rust_crypto` feature), argon2 0.6 (`hash_password(bytes)` generates its own salt). Check `~/.cargo/registry/src` when an API is unclear.

## Commands (web)

Run these from `web/`. `.env.local` sets `VITE_API_PROXY` (default `http://localhost:8088`) and `VITE_TENANT_ID` (pre-fills the store code on the login screen).

```bash
npm run dev        # Vite on :5173; proxies /v1 (including the WebSocket) to the API
npm run build
npx oxlint src     # lint (the scaffold's `npm run lint`)
```

There are no frontend tests yet. For a visual check, headless Edge (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`) can be driven with `puppeteer-core`. Install it in a scratch folder, not in `web/`. The login inputs are `#username` and `#password`.

## Frontend conventions (`web/`)

- **Stack:** plain JavaScript (no TypeScript), React 19, antd 6, antd-mobile 5 (mobile shell only; locale `vi-VN` set in `main.jsx`, theme via `--adm-color-primary`), Recharts 3, `motion` (import from `motion/react`), `lucide-react` icons, TanStack Query 5, Zustand 5, react-router 7, Vite 8, dayjs. Avoid antd-mobile's imperative `Toast`/`Dialog`; use antd's `App.useApp()` instead.
- **antd 6 renamed props:** use `destroyOnHidden` (not `destroyOnClose`), `Descriptions items=[...]` (not children), Drawer `size` (not `width`), `Alert title` (not `message`), `Select showSearch={{ optionFilterProp | filterOption, onSearch }}`, Divider `titlePlacement`, `Space orientation`. Check `node_modules/antd/es/<comp>/*.d.ts` for `@deprecated` markers.
- **Auth:** the access token lives in memory only (`app/auth.js`). On load, `App.jsx` calls `/auth/refresh` with the cookie. `api/client.js` retries a 401 once after a single-flight refresh, and `errorMessage()` maps the server's English messages to Vietnamese. When the backend adds a user-facing message, add it to the `VI` map there.
- **Same origin:** the app always calls `/v1` relatively, and the Vite proxy (or nginx in production) forwards it to the API. Keep it that way: the refresh cookie (`SameSite=Strict`, `Path=/v1/auth`) and the WebSocket depend on it.
- **Timezones:** show times in the branch timezone (`useCurrentBranch().tz`) with `inTz()` from `utils/format.js`. Build times with `dayjs.tz('YYYY-MM-DD HH:mm', tz)` and send them with `toApi()`. Never use the browser's local timezone.
- **Data and state:** server data goes through TanStack Query, with keys like `['appointments', branchId, day]`. After a write, invalidate by prefix (`['appointments']`, `['invoices']`, `['customers']`). The POS cart is a Zustand store (`features/pos/cart.js`), so it survives navigation. Its `checkoutKey` is the `Idempotency-Key` and is regenerated only by `reset()` after a successful sale.
- **Calendar:**
  - The calendar is custom-built, one column per staff member, because the FullCalendar resource view is a paid plugin.
  - Grid geometry is set by the constants at the top of `CalendarPage.jsx`.
  - Each block is one appointment item, in its performer's column. Drag-and-drop sends `PATCH /appointments/{id}/items/{item_id}` with `{starts_at, staff_id}`. The server decides whether the slot is free.
  - `AppointmentForm.jsx` (used by `AppointmentModal`) edits the item rows: service, performer (with Rảnh/Bận from `/staff/availability`), times, room, seller (defaults to the signed-in staff via `useMyStaff`), price if `appointment.price`. On a 409/400 with `item_index` it marks that row and offers the suggested start.
  - The realtime socket is app-wide (`app/live.js`, mounted by `AppLayout`): appointment events invalidate `['appointments']` and `['appointment']`, `notification` events invalidate `['notifications']` and show a toast. `useLive(s => s.status)` gives the connection state.
- **Look and feel:** design tokens live in `app/theme.js` (antd `ConfigProvider` theme) and are mirrored as CSS variables at the top of `index.css` (`--brand`, `--ink*`, `--line`, `--shadow-*`, `--radius`). The font is Be Vietnam Pro (`@fontsource/be-vietnam-pro`, weights 400–700, imported in `main.jsx`). Brand colour stays `#c2185b`. Use the variables in new CSS rather than raw greys.
  - `ui.css` (imported after `index.css`) holds the redesign: warm background, extra tokens (`--brand-grad`, `--surface-2`, `--shadow-brand`, `--ease`), tones `.tone-rose|violet|teal|amber|sky|green`, and the shared component classes (`.ui-stat*`, `.ui-pill`, `.ui-avatar`, `.ui-toolbar`, `.ui-empty`, `.ui-barlist`, `.ui-money`, `.ui-code`, `.ui-grad-text`). It overrides `index.css` per area (shell, dashboard, reports, calendar, POS, mobile schedule, booking site). Put new styling there.
  - Shared pieces are in `components/ui.jsx`: `PageMotion` (route fade; each layout wraps `Outlet`), `Stagger`/`StaggerItem`, `IconChip`, `StatCard` (icon, value, `Delta`, optional `Sparkline` shown with ≥ 3 non-zero points), `Avatar`/`Person` (hue per name), `Toolbar`, `EmptyState`, `StatusPill`, `Pill` (takes an antd Tag colour, so the `*_STATUS` maps in `utils/format.js` work), `BarList`. Non-component helpers live in `utils/ui.js` and `utils/chart.js` (`ACCENT`, `MUTED`, `GRID`, `AXIS`, `compact`) so fast refresh keeps working; `components/charts.jsx` has `ChartTip`. Prefer `Pill` over antd `Tag` for statuses and lucide icons (`size={18} strokeWidth={1.9}` in menus) for new UI.
  - Desktop shell (`AppLayout` → `DesktopLayout`): grouped side menu (`MENU` groups: Vận hành, Danh mục, Nhân sự, Tài chính), a sticky header with the page title (`app/titles.js`: `pageTitle`, shared with the mobile `routeInfo`), the branch picker (only with more than one branch), a bell and the user menu (Đổi mật khẩu, Đăng xuất). `GET /me` returns `username`, `role_name` and `shop_name` (the tenant name, shown as the brand) for it.
  - `components/Logo.jsx` draws the mark; each instance needs its own gradient id (`useId`).
  - Cards and tables get a soft shadow and no border globally (`index.css`, "Surfaces"); tables inside cards, drawers and modals drop it.
  - The login page is split: a brand panel and the form, one column below 860 px.
- **Mobile UI (§10):** `AppLayout` picks `MobileLayout` below 768 px (`utils/useIsMobile.js`), else the side-menu layout; both use the same `/admin/*` routes.
  - Bottom tabs: Tổng quan (`features/dashboard`; staff without `report.view` get `MySummary`), Lịch dịch vụ (`features/schedule`), the raised + (sheet: add appointment / add invoice), Thông báo (`features/notifications`, badge from `useUnreadCount`), Nhiều hơn (`features/more`, driven by `app/moreMenu.js` with a `perm` per entry, plus check-in/out).
  - Schedule filters live in the query string (`schedule/filters.js`): `from`, `to`, `staff`, `status`, `pay`, `view=list|time|staff`, `day`. The list uses cursor paging (`limit`/`after`) with swipe actions; the time and staff views show one day and book an empty slot on press-and-hold.
  - `/admin/appointments/:id` (detail), `/new?start=&staff_id=` and `/:id/edit` wrap `AppointmentForm`. `/appointments/:id` (the notification `payload.url`) redirects there; `app/links.js` maps payload URLs.
  - `useMyStaff()` returns the staff profile (`/me/staff` → `.staff`); `useMyOverview()` returns `{ staff, open_shift, next_shift }`.
  - Charts follow the emphasis form: current period in the brand color, previous period in gray, with legend and tooltip.
- **Pages added in step 4:**
  - `features/products`, `inventory` (levels, movements, the receipt and stocktake modals), `packages`, `cashbook` and `reports`. Reports draw bar charts with plain CSS (`.bars`), with no chart library.
  - `customers/CustomerDrawer.jsx`: profile, packages, wallet and history, plus "Bán hàng", which opens the POS with the customer preselected.
  - `services/MaterialsModal.jsx`: the bill of materials for a service.
  - The POS has four tabs: service, product, package and top-up. Service lines have a performer and a seller ("TV:"); checking out an appointment fills `appointment_item_id`. When a customer is picked, it shows their wallet and active packages ("còn x/y" buttons, and a "Trừ buổi" link on matching lines). The cart's `toItems()` builds the API `items`.
  - After a sale or a void, invalidate `customer-packages`, `wallet`, `products`, `stock`, `cashbook` and `report` as well.
- **PWA (§7):** `vite-plugin-pwa` with `injectManifest`, so `src/sw.js` is our own worker (Workbox precache, SPA navigation fallback, `NetworkFirst` cache `spa-api` for schedule reads, `push` and `notificationclick`).
  - `app/pwa.js`: `registerPwa()` (called in `main.jsx`), the `usePwa` store (update prompt, `beforeinstallprompt`), `usePush`/`enablePush`/`disablePush`, `usePushSync` (re-posts the subscription for whoever signs in), `useSwNavigation` (a clicked notification posts `{type:'open', url}`), and the shared `logout(qc)`, which unregisters the device on the server and deletes the `spa-api` cache. Always log out through it.
  - UI: `features/notifications/PushSettings.jsx` (`PushSettings` on "Nhiều hơn", `PushPrompt` on the notifications page). The SW skips the system notification while the app is visible and focused (the WebSocket toast covers it).
  - Push needs a secure context: `localhost` or HTTPS. A phone opening `http://<LAN IP>:5173` gets no service worker. `npm run dev` serves the worker too (`devOptions`); `npm run preview` (port 4173) serves the build with the same `/v1` proxy.
  - Icons in `public/` (`pwa-192/512`, `pwa-maskable-512`, `apple-touch-icon`, `badge-96`) were rendered from `favicon.svg` with headless Edge.
  - Headless Edge can subscribe for real (WNS endpoint). `ServiceWorker.deliverPushMessage` over CDP fakes a push for testing.
- **Team pages** (`features/team/`):
  - `ShiftsPage` (`/admin/shifts`, menu entry for everyone). With `staff.view` it shows a week grid of the branch's staff; with `staff.manage` you can add or edit shifts (templates, check-in/out corrections) and "Sao chép tuần trước". Phones and staff without `staff.view` get one day at a time (staff use `/me/shifts`). `?week=&day=` are in the URL. Shift state: planned, working, done or absent ("Vắng" = ended without a check-in); late is more than `LATE_GRACE` (5) minutes.
  - `AccountsPage` (`/accounts` list, `/staff/{id}/account` create and patch). The owner account has no staff link and is read-only here.
  - `RolesPage`: permission matrix labelled by `perms.js` (`MODULES`, `PRESETS`). Ticking a module stores `<module>.*`.
  - `ChangePasswordModal` (`POST /auth/password`) is opened from the desktop header and from "Nhiều hơn".
  - When the server adds a permission, add its label to `perms.js`.
- **Payroll** (`features/payroll/`, `/admin/payroll`): month table with totals, a drawer of commission lines, and Excel export (`exportPayroll.js`, ExcelJS loaded with a dynamic `import()` and kept out of the SW precache). "Xuất Excel toàn bộ" writes a "Bảng lương" summary sheet plus one sheet per staff member; the row button exports only that person's sheet. A staff sheet has "Lương cơ bản" and "Tổng hoa hồng" (a `SUM`) on row 2, then STT, Ngày, Khách hàng, Tên hàng, Doanh thu tính thưởng, Doanh thu tính hoa hồng, Mức, Tiền hoa hồng; sell lines get "(tư vấn bán)" after the item name.
- **Online booking site** (`features/booking/`): `App.jsx` sends `/book/*` to `BookingApp` before the staff bootstrap. There is no customer sign-in. `customerApi.js` has its own axios instance `capi` and keeps `[{id, token}]` per shop in localStorage (`spa.bookings.<tenantId>`, newest 30) plus the last name and phone (`spa.booking.contact`) to prefill the form. Pages: `BookPage` (services → staff, day and time → confirm with name, phone and note) and `MyPage` (the bookings saved on this device, read with their tokens, with cancel; a 404 drops the entry). `shop.js` gives `{tenantId, info}` from the shell. Styles are the `.bk-*` rules in `index.css`.
  - `/admin/online-booking` (`OnlineBookingPage`, `branch.manage`): the link to share, branch hours and on/off, and switches for services (`service.manage`) and staff (`staff.manage`).
- **Printing:** `components/printReceipt.jsx` renders `<Receipt>` into `#print-root` and calls `window.print()`. CSS in `index.css` hides `#root` when printing.
- **Commission inputs:** `components/CommissionInput.jsx` takes `{type, value}` in API units and shows whole percents; `utils/commission.js` (`commFrom`, `commTo`) maps to the `<role>_comm_type/value` fields.
- **Permissions:** menu items and buttons check `useAuth(s => s.can)('perm')`. This only hides controls; the server enforces permissions.

## Architecture: rules the code must follow

**Modular monolith.** Each backend module under `src/modules/<name>/` has three layers: `handler.rs` (HTTP) → `service.rs` (business logic) → `repo.rs` (SQL), plus `dto.rs`. The modules are appointment, pos, customer, package, inventory, staff, cashbook, report and public_booking.

**Data invariants.** These are design decisions. Do not change them without updating the design doc.
- **Money** is a `BIGINT` count of VND. Never use float or decimal for money. Quantities may be `numeric(12,3)`.
- **Time** is stored as `timestamptz` in UTC and displayed in the branch's timezone (`branches.timezone`, default `Asia/Ho_Chi_Minh`).
- **IDs** are UUID v7. The `uuid` crate needs its `v7` feature, which the §10 scaffold commands do not enable.
- **Multi-tenancy:** every business table has `tenant_id`, and many also have `branch_id`. Always take `tenant_id` from the auth token, never from the request. Customer-facing APIs likewise take `customer_id` from the token. Postgres RLS is an optional second layer.
- **Double-booking** is prevented in the database with `EXCLUDE USING gist` on `appointment_items` `(staff_id, tstzrange)` and `(room_id, tstzrange)` where `blocks_slot`, which needs `btree_gist`. Map an exclusion violation to `409 Conflict`. Do not rely only on checks in application code.
- **Invoices are immutable once paid.** `invoice_items` stores a copy of the name and price at the time of sale. To correct an invoice, `void` it and post reversing entries. Never hard-delete financial data. Customers are soft-deleted with `deleted_at`.
- **Inventory:** `stock_movements` is the source of truth (positive qty = in, negative = out). `stock_levels` is a cache and must be updated in the same transaction.
- **Package balances:** `customer_package_balances.remaining` has `CHECK (remaining >= 0)`.

**Payment is one DB transaction** (§4). In a single transaction it:
1. creates the invoice and its items
2. deducts package sessions with `UPDATE ... SET remaining = remaining - 1 WHERE ... AND remaining > 0`, then asserts `rows_affected == 1`
3. writes stock movements for products and for the materials each service uses
4. records payments, and for wallet payments also updates the wallet balance and writes `wallet_transactions`
5. computes commissions per line: `perform` for `staff_id`, `sell` for `seller_staff_id` (§11)
6. writes cash book entries for every non-wallet payment, with its method
7. sets the appointment to `done` and adds loyalty points

Use `FOR UPDATE` or a conditional `UPDATE` so that two cashiers cannot spend the same balance at once.

**API conventions** (§5):
- Use the `/v1` prefix.
- Mobile and offline write requests carry an `Idempotency-Key` header, backed by the `idempotency_keys` table.
- Real-time calendar updates go over `GET /ws/calendar`.
- Photo uploads use presigned URLs to a private MinIO/S3 bucket. Skin photos are sensitive personal data and require `customers.photo_consent_at`.

**Auth** (§8):
- argon2 password hashes.
- 15-minute JWT access tokens.
- Refresh tokens are rotated per device and stored hashed. The web app keeps them in an `HttpOnly` cookie.
- RBAC uses `roles.permissions` strings such as `invoice.create` and is enforced in middleware.
- Customer OTP codes are hashed, expire after 5 minutes, and are rate-limited.

**Frontend routing by audience:**
- `/admin/*` is laid out for desktop.
- `/staff/*`, `/customer/*` and `/book` are laid out for mobile, with bottom tabs.

Code is organized by feature under `web/src/features/`.

## Gotchas

- A phone opening the dev server at `http://<LAN IP>` is not a secure context: `crypto.randomUUID` is missing (use `utils/uuid.js`), there is no service worker or push, and with `COOKIE_SECURE=true` the refresh cookie is dropped, so a reload logs out. Pages render inside `components/PageBoundary.jsx`, which shows an error card instead of a blank screen.

- After adding a dependency, the Vite dev server re-optimizes it and reloads the page on first load. A scripted browser test that starts right then loses its page ("Execution context was destroyed"); just rerun it.

- FullCalendar's resource (staff/room column) views are a paid Premium plugin. The free alternative is `react-big-calendar`, or custom per-staff columns.
- Web Push on iOS works only for installed PWAs (iOS 16.4+). Customer reminders should go through Zalo ZNS or SMS. Web Push is mainly for staff.
- Follow the build order in §9. The MVP is reached after step 3 (backend foundation → appointments → calendar + POS + transactional payment).
