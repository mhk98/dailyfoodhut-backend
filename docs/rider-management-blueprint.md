# Rider Management Module: Review and Production Blueprint

Written for: the developers and product owner of the Daily Food Hut admin panel (Node.js, Express, Sequelize, MySQL, React).

Scope of the code review: `app/modules/rider/` (routes, controller, service, models), the rider parts of `models/index.js`, the `rider_pickup` menu permission, and the admin pages in `src/pages/rider/` (`ParcelTab`, `CollectionTab`, `RiderListTab`, `RiderPickupPage`). Items marked **Not verified** are in the requested feature list but were not found in the code reviewed.

---

## 1. Existing Module Analysis

### 1.1 Current structure (as found in code)

| Area | Implementation |
|---|---|
| Riders | `Riders` table (`name`, `phone`, `area`, `vehicleType`, `status` active/inactive, `note`), soft delete (`paranoid`) |
| Parcels | Rider columns added to `Orders` at runtime: `riderId`, `riderName`, `riderAssignedAt`, `parcelStatus`, `parcelStatusAt` |
| Parcel statuses | `in_review`, `in_transit`, `waiting_for_delivery`, `delivered`, `returned` (with legacy aliases) |
| COD | Computed per rider: `codDue = totalBill - advance` for delivered parcels, minus `RiderDeposits` sum |
| Deposits | Insert-only `RiderDeposits` (`riderId`, `amount`, `note`) |
| Permission | One menu permission, `rider_pickup`, guards every rider endpoint |
| API | `GET/POST /riders`, `PUT/DELETE /riders/:id`, `GET /riders/parcels`, `PATCH /riders/parcels/:orderId/assign`, `PATCH /riders/parcels/:orderId/status`, `GET /riders/collections`, `POST /riders/:id/deposits` |

### 1.2 Strengths

| # | Strength | Evidence |
|---|---|---|
| S1 | Clear separation from courier sync (the code comment says so) | `rider.service.js` header |
| S2 | Legacy status values are read-mapped, so old data still shows correctly | `LEGACY_STATUS`, `DB_VALUES_BY_STATUS` |
| S3 | Riders are soft-deleted, so history survives | `paranoid: true` |
| S4 | Pagination with a hard cap (`MAX_LIMIT = 200`) on parcel lists | `listParcels` |
| S5 | Parcel status counts are returned for summary cards | `meta.counts` |
| S6 | Sequelize parameterised queries, so no raw SQL injection in the rider filters | all `where` clauses |
| S7 | Only active riders can be assigned | `assignRider` check |
| S8 | Route ordering avoids `/parcels` being read as a rider id | `rider.routes.js` comment |

### 1.3 Missing (current gaps)

- No assignment history (reassignment overwrites `riderId`).
- No status transition history; no record of who changed what.
- No delivery attempts, failed-delivery reasons, proof of delivery, OTP, photos or signatures.
- No rider profile, attendance, performance, salary or commission.
- No COD settlement entity, no deposit approval, no receipts, no reversal.
- No zones or routes.
- No rider notifications.
- No reports or audit log.
- Rider settings page: **Not verified** in the code reviewed.
- Rider dashboard and rider profile page: **Not verified** (not present in `src/pages/rider/`).

### 1.4 Business logic risks

| # | Risk | Where | Impact |
|---|---|---|---|
| B1 | Any parcel status can be set to any other status (no transition rules) | `updateParcelStatus` | A parcel can go from `delivered` back to `in_review`; COD totals change silently |
| B2 | `delivered` is set with no proof and no COD amount confirmed | `updateParcelStatus` | Cash can be counted without evidence |
| B3 | Status can be changed on orders that are cancelled, incomplete or not yet confirmed | `updateParcelStatus`, `assignRider` | Ghost deliveries in COD totals |
| B4 | Reassigning a rider overwrites the old one, with no history | `assignRider` | Disputes cannot be resolved |
| B5 | `riderAssignedAt` and `parcelStatusAt` are not reset on reassignment | `assignRider` | Wrong SLA timings |
| B6 | Deleting a rider sets `riderId = null` on all their orders | `deleteRider` | Delivered parcels lose their owner; COD for that rider disappears from the list while cash may still be unsettled |
| B7 | Deleting a rider does not check the outstanding COD balance | `deleteRider` | Balance is lost from the view |
| B8 | COD ignores delivery charge, rider commission and partial collections | `codDueOf` | Amount due may be wrong |
| B9 | `codDue` is calculated from `totalBill - advance` at read time | `getCollections` | If an order is edited later, historical COD changes |
| B10 | No settlement period: "deposited" is an all-time sum | `getCollections` | Cannot close a day or a week |
| B11 | Deposits cannot be voided or corrected | `riderDeposit` has no update/delete route | Typos need manual DB edits |
| B12 | Balance can become negative (overpayment) with no warning | `addDeposit` | Advance credit is hidden |
| B13 | `failed` legacy value is folded into `returned` on read | `LEGACY_STATUS` | Failed attempts are lost as a separate fact |
| B14 | `Number(query.riderId)` is not validated; a non-numeric value becomes `NaN` | `listParcels` | Unexpected query results |

### 1.5 Security issues

| # | Issue | Where | Severity |
|---|---|---|---|
| SEC1 | One permission (`rider_pickup`) grants assign, status change, COD view, deposit, rider create and delete | `rider.routes.js` | High |
| SEC2 | No audit: service functions do not receive `req.user`, so actions are not attributed | `rider.controller.js`, `rider.service.js` | High |
| SEC3 | `addDeposit` has no upper bound, no duplicate check and no approval step | `addDeposit` | High (fraud risk) |
| SEC4 | Phone numbers are not unique and not normalised | `Rider` model | Medium |
| SEC5 | No input schema validation library; manual checks only | `validateRider` | Medium |
| SEC6 | LIKE search does not escape `%` and `_` | `listParcels`, `listRiders` | Low |
| SEC7 | No rate limit on deposit or status endpoints | routes | Medium |
| SEC8 | No rider-facing auth: riders have no login, so they cannot prove identity on delivery | model | Design gap |

### 1.6 Database issues

| # | Issue |
|---|---|
| DB1 | Rider columns on `Orders` are added at runtime from `models/index.js` (`describeTable` + `addColumn`), not through versioned migrations. |
| DB2 | No index on `Orders.riderId` or `Orders.parcelStatus`. The status-count query and rider-filter query run a full scan as order volume grows. |
| DB3 | `RiderDeposits.riderId` has no foreign key and no index. |
| DB4 | `Riders.phone` has no unique index. |
| DB5 | `Orders.parcelStatus` is a free `STRING(32)`; no enum or check constraint. |
| DB6 | No COD ledger table; balances are derived by summing on every request. |
| DB7 | `getCollections` loads every delivered order of every rider with no date filter and no pagination. |

### 1.7 UI issues (admin pages)

- Rider assignment is a dropdown per parcel; with many riders it becomes hard to use (needs search-in-dropdown and an "active area" filter).
- COD tab shows an all-time balance with no date range and no export.
- Deposit form has no receipt number, payment method or date; there is no confirmation step.
- No parcel detail drawer: staff cannot see history, customer address map or timeline from the list.
- Status change is a dropdown with no confirmation and no reason prompt for failed or returned parcels.
- Parcel list has no bulk actions (bulk assign, bulk status).

---

## 2. Business Workflow Review

### 2.1 Current workflow (as implemented)

```
Customer Order
   |
   v
Admin Review ------------------ (no explicit step; parcelStatus = null means in_review)
   |
   v
Assign Rider  (riderId set, parcelStatus stays in_review)
   |
   v
Pickup  (no separate step; admin sets in_transit manually)
   |
   v
Transit  (in_transit)
   |
   v
Delivered  (delivered; no proof, no COD confirmation)
   |
   v
COD Collection  (derived: totalBill - advance)
   |
   v
COD Settlement  (deposit rows; no approval)
   |
   v
Accounts Verification  (does not exist)
   |
   v
Completed  (does not exist)
```

### 2.2 Problems in the current workflow

1. Pickup is not a real step. `in_review` is also the default when `parcelStatus` is null.
2. Assignment does not require the order to be confirmed or ready.
3. Transit can be skipped; delivered can be set from any state.
4. Delivered does not require a delivery outcome (cash, partial, refused, paid online).
5. COD is not tied to a specific collection event; it is a formula.
6. Settlement is a sum of deposits; there is no approval, so the rider self-declares.
7. Accounts verification and completion do not exist; orders never close.

### 2.3 Recommended workflow

```
                   +-----------------+
 Customer Order -> | ORDER_CONFIRMED |  (order status from Order module)
                   +--------+--------+
                            |  admin reviews, checks address/zone
                            v
                   +-----------------+
                   |  READY_TO_ASSIGN|
                   +--------+--------+
                            |  assign (creates Assignment row)
                            v
                   +-----------------+   rider accepts / admin force-accepts
                   |    ASSIGNED     |
                   +--------+--------+
                            |  rider scans parcel / pickup confirmed
                            v
                   +-----------------+
                   |   PICKED_UP     |
                   +--------+--------+
                            |
                            v
                   +-----------------+
                   |   IN_TRANSIT    |
                   +--------+--------+
                            |  rider reaches customer
                            v
                   +-----------------+   failed attempt --> +----------------+
                   | OUT_FOR_DELIVERY|                      | DELIVERY_FAILED| --> reattempt (back to OUT_FOR_DELIVERY) or RETURN_IN_TRANSIT
                   +--------+--------+                      +----------------+
                            |  OTP / photo / signature + COD collected
                            v
                   +-----------------+
                   |   DELIVERED     |  (locked COD record created, status final for rider)
                   +--------+--------+
                            |  rider submits cash handover
                            v
                   +-----------------+
                   | COD_HANDED_OVER |  (pending admin verification)
                   +--------+--------+
                            |  accounts verifies amount vs. ledger
                            v
                   +-----------------+
                   | COD_SETTLED     |  (part of a settlement batch)
                   +--------+--------+
                            |  accounts closes batch
                            v
                   +-----------------+
                   |    COMPLETED    |
                   +-----------------+

  RETURN path:  RETURN_IN_TRANSIT -> RETURNED_TO_WAREHOUSE -> (stock restored) -> CLOSED
```

### 2.4 Status transition table

| From | To | Who | Required data | Side effects |
|---|---|---|---|---|
| READY_TO_ASSIGN | ASSIGNED | Admin with `rider.assign` | riderId | Assignment row, notify rider |
| ASSIGNED | ASSIGNED (reassign) | Admin with `rider.assign` | new riderId, reason | Close old assignment, open new, notify both |
| ASSIGNED | PICKED_UP | Rider or admin | scan or confirmation | Timestamp |
| PICKED_UP | IN_TRANSIT | Rider or admin | none | Timestamp |
| IN_TRANSIT | OUT_FOR_DELIVERY | Rider or admin | none | Timestamp |
| OUT_FOR_DELIVERY | DELIVERED | Rider (or admin override with reason) | OTP or proof, COD amount collected | Creates COD ledger entry, locks COD amount |
| OUT_FOR_DELIVERY | DELIVERY_FAILED | Rider | reason code | Attempt row, notify customer |
| DELIVERY_FAILED | OUT_FOR_DELIVERY | Admin | new date | Reattempt count +1 |
| DELIVERY_FAILED | RETURN_IN_TRANSIT | Admin | reason | Return flow |
| RETURN_IN_TRANSIT | RETURNED_TO_WAREHOUSE | Admin | warehouse scan | Stock restore (order module) |
| Any | Any other | Nobody | none | Rejected with 409 |

---

## 3. Feature Gap Analysis

Priority: **P1** = needed for production courier operations, **P2** = needed within a quarter, **P3** = nice to have.

| Feature | Status today | Priority | Recommendation |
|---|---|---|---|
| Rider Dashboard | Missing | P1 | Today's assigned, picked up, delivered, failed, COD due, cash handed over |
| Rider Profile | Missing | P1 | Personal, vehicle, documents, area, status, assigned zones, bank/bKash for salary |
| Rider Attendance | Missing | P2 | Check-in/out with location; ties to salary |
| Rider Performance | Missing | P2 | On-time %, delivered/failed ratio, average delivery time, COD accuracy |
| Rider Timeline | Missing | P1 | Chronological list of assignments, status changes and COD events per rider |
| Activity Log | Missing | P1 | Who did what, when, from which IP (see Audit Log) |
| Assignment History | Missing | P1 | One row per assignment, with reason on reassignment |
| Delivery Attempts | Missing | P1 | Attempt number, time, outcome, reason, photo |
| Failed Delivery Reason | Missing | P1 | Reason codes (customer unavailable, refused, wrong address, cancelled, other) |
| Delivery Proof | Missing | P1 | Photo, signature or OTP as proof; mandatory for COD |
| OTP Delivery | Missing | P1 | OTP sent to customer on "out for delivery"; rider enters to confirm |
| Delivery Photo | Missing | P2 | Stored with the attempt; compressed; private bucket |
| Customer Signature | Missing | P3 | Canvas capture on rider app |
| Delivery Zone | Missing | P1 | Zones linked to districts/thanas; riders have zones; auto-suggest on assign |
| Route Management | Missing | P3 | Optimised stop order per rider per day |
| Rider Notification | Missing | P1 | SMS/push on assignment, reassignment, failed attempt, settlement |
| Salary | Missing | P2 | Fixed + per-parcel + per-attendance; monthly payroll run |
| Commission | Missing | P2 | Per delivered parcel, with rules by zone or parcel value |
| COD Ledger | Missing | P1 | Immutable ledger: collected, handed over, adjusted, settled |
| Settlement | Missing | P1 | Batch per rider per day/week; states open, submitted, verified, closed |
| Reports | Partial (COD list only) | P1 | Daily delivery, COD, rider performance, failed reasons, aging of unsettled COD |
| Audit Log | Missing | P1 | Append-only table for every mutation, with actor, old and new values |

### 3.1 Additional features recommended

| Feature | Priority | Why |
|---|---|---|
| Rider app (mobile web) with login | P1 | Riders update status themselves; reduces admin workload and errors |
| Rider account linked to user table | P1 | Identity for audit and permissions |
| Split permissions (view, assign, status, collect, settle, manage riders) | P1 | Least privilege |
| Cash handover receipt (PDF or ID) | P1 | Proof for disputes |
| Partial COD collection | P2 | Customers often pay part |
| Bulk assign and bulk status | P2 | Large daily volumes |
| Parcel detail drawer with timeline | P1 | Support staff need one place |
| Dispute / claim workflow | P2 | Customer says paid, rider says not paid |
| Rider blacklist / suspension with reason | P2 | Control fraud |
| Return and warehouse receive scan | P2 | Returns need stock restore |
| Real-time updates (socket) on parcel status | P2 | Dashboard freshness; the backend already has socket.io |
| SLA timers per zone | P3 | Late delivery alerts |
| Export (CSV/XLSX) on every table | P2 | Accounts team |
| Two-person approval for deposit above a threshold | P2 | Fraud control |

---

## 4. Database Review

### 4.1 Required tables

| Table | Purpose | Key relationships | Notes |
|---|---|---|---|
| `riders` | Rider master record | 1:1 optional `users`; 1:N assignments, attempts, ledger, settlements, attendance | Keep existing; add `user_id`, `employee_code` (unique), `zone_id`, `national_id` (encrypted), `joined_at`, `status`, `deleted_at` |
| `rider_documents` | ID, licence, photo files | N:1 riders | Store file path and type; access through signed URL |
| `rider_zones` | Zone master | N:M riders via `rider_zone_map` | Zone = district + thanas |
| `rider_zone_map` | Rider-zone assignment | riders, zones | Unique (rider_id, zone_id) |
| `delivery_zones` | Zone definition | N:1 orders (via district/thana) | Shared with Delivery Areas module if one exists |
| `rider_assignments` | Every assignment, including reassignments | N:1 orders, N:1 riders | Replaces single riderId on Orders as the history source |
| `parcel_status_history` | Every status change | N:1 orders, N:1 users (actor) | Append only |
| `delivery_attempts` | Each attempt | N:1 orders, N:1 riders | Attempt_no, outcome, reason_code, at, photo_id |
| `delivery_proofs` | OTP / photo / signature | 1:1 attempt | Hash OTP; store file path |
| `failed_reasons` | Reason code master | 1:N attempts | Seeded list |
| `cod_ledger` | Immutable money events | N:1 orders, N:1 riders, N:1 settlements | Types: collected, adjusted, handed_over, settled, reversed |
| `cod_settlements` | Settlement batch | N:1 riders, 1:N cod_ledger | status: open, submitted, verified, closed |
| `rider_deposits` | Cash handover (existing RiderDeposits, renamed or extended) | N:1 riders, optional N:1 settlements | Add `status`, `received_by`, `receipt_no`, `method` |
| `rider_attendance` | Check in/out | N:1 riders | Lat/long optional |
| `rider_salary_runs` | Monthly payroll batch | N:1 riders | Status and total |
| `rider_salary_items` | Lines in payroll | N:1 salary run | Fixed, per parcel, attendance, deduction |
| `rider_commission_rules` | Rules by zone or value | N:1 zones | Effective dates |
| `rider_notifications` | Notifications to riders | N:1 riders | Read state |
| `audit_logs` | Append-only audit | N:1 users | actor_id, entity, entity_id, action, before (JSON), after (JSON), ip, user_agent, created_at |
| `rider_settings` | Key-value settings | none | Attendance on/off, COD limits, auto-assign rules |

### 4.2 Relationships (summary)

```
users 1---0..1 riders
riders 1---N rider_zone_map N---1 delivery_zones
riders 1---N rider_assignments N---1 orders
orders 1---N parcel_status_history
orders 1---N delivery_attempts 1---0..1 delivery_proofs
delivery_attempts N---0..1 failed_reasons
orders 1---N cod_ledger N---1 riders
riders 1---N cod_settlements 1---N cod_ledger
cod_settlements 1---N rider_deposits
riders 1---N rider_attendance
riders 1---N rider_salary_items N---1 rider_salary_runs
riders 1---N rider_notifications
```

### 4.3 Normalisation

- `Orders` should not own rider state. Keep `riderId` and `parcelStatus` only as a cached "current" pointer, updated by the service inside one transaction with `rider_assignments` and `parcel_status_history`.
- `riderName` must not be stored on orders; read it from `riders`. Storing it caused stale names after renames.
- Balances (`balance`, `codDue`) should not be stored as columns; derive them from `cod_ledger` through a view or a summary table refreshed by the service.
- `failed_reasons` is a lookup table, not free text.
- Zones should be one table shared by delivery areas, riders and charges.

### 4.4 Indexes

| Table | Index | Reason |
|---|---|---|
| orders | (riderId, parcelStatus) | Rider filter and status counts |
| orders | (parcelStatus, parcelStatusAt) | Status lists sorted by time |
| orders | (riderAssignedAt) | Assignment reports |
| orders | (customerPhone) | Search |
| orders | (orderId) unique | Search and lookup |
| rider_assignments | (order_id, is_current) | Current assignment lookup |
| rider_assignments | (rider_id, assigned_at) | Rider timeline |
| parcel_status_history | (order_id, created_at) | Timeline |
| delivery_attempts | (order_id, attempt_no) unique | Attempt numbering |
| cod_ledger | (rider_id, type, created_at) | Balance and aging reports |
| cod_ledger | (order_id, type) | COD per order |
| cod_settlements | (rider_id, status) | Open batches |
| rider_deposits | (rider_id, created_at) | Deposit history |
| riders | phone unique (or unique among non-deleted) | Duplicate prevention |
| riders | employee_code unique | Lookup |
| audit_logs | (entity, entity_id, created_at) | Entity history |
| audit_logs | (actor_id, created_at) | User activity |
| rider_attendance | (rider_id, work_date) unique | One row per day |

### 4.5 Data integrity rules

- Foreign keys on every `*_id` column, with `ON DELETE RESTRICT` for riders and orders; soft delete instead.
- `cod_ledger` rows are never updated or deleted; corrections are new rows of type `adjusted` or `reversed`.
- Amounts stored as `DECIMAL(12,2)`; never `FLOAT`.
- Timestamps in UTC; display in Asia/Dhaka.
- Use database transactions for: assignment, status change, COD collection, deposit, settlement close.

---

## 5. UI/UX Review and Recommendations

### 5.1 Menu structure

```
Rider Management
├── Dashboard               (today's KPIs, alerts)
├── Parcels                 (all parcels, filters, bulk actions)
│   ├── In Review
│   ├── In Transit
│   ├── Waiting for Delivery
│   ├── Delivered
│   └── Returned / Failed
├── Riders
│   ├── Rider List
│   └── Rider Profile       (per rider, opened from list)
├── Assignment Board        (drag-and-drop or quick assign by zone)
├── COD
│   ├── COD Ledger
│   ├── Cash Handover       (deposits, receipts)
│   └── Settlements
├── Attendance              (P2)
├── Salary & Commission     (P2)
├── Reports
└── Settings
    ├── Zones
    ├── Failed reasons
    ├── Auto-assign rules
    └── Notification templates
```

Keep the existing status tabs as filters on Parcels; do not make them separate pages.

### 5.2 Dashboard

- Top row: Total today, In review, In transit, Waiting, Delivered, Failed/Returned (cards with delta vs yesterday).
- Second row: COD to collect today, COD collected, cash handed over, unsettled balance (highlight over the threshold).
- Third row: rider table sorted by unsettled COD and failed count.
- Alerts: riders with COD over limit, parcels unassigned for more than X hours, parcels waiting for delivery past SLA.

### 5.3 Parcel list

- Columns: Order, Customer (name, phone), Area/district, Amount, COD due, Status (coloured chip), Rider (avatar and name), Assigned at, Age.
- Sticky header; server-side pagination and sort.
- Filters: status, rider, zone, date range, COD yes/no, search (order id, phone, name).
- Row click opens the detail drawer (not a new page).
- Bulk toolbar appears on selection: assign rider, change status, export.

### 5.4 Rider dropdown

- Searchable combobox; shows name, phone, zone, current load (parcels open) and status.
- Only active riders are selectable; riders in the order's zone are shown first.
- Show a warning when the rider has COD balance over the limit.
- Keyboard accessible (arrow keys, enter).

### 5.5 Order details drawer

Sections, top to bottom:
1. Header: order id, status chip, total, COD due.
2. Customer: name, phone (click to call), address with map link.
3. Rider: current rider, assigned at, change rider button (with reason).
4. Timeline: assignments, status changes, attempts, proof, COD events.
5. Items summary.
6. Actions: change status (only allowed transitions shown), add failed reason, upload proof, print slip.

### 5.6 Rider profile layout

- Left: photo, name, phone, status, zones, vehicle.
- Right tabs: Overview (KPIs), Parcels (current and history), COD (ledger and balance), Attendance, Performance, Documents, Activity log.
- Actions: edit, deactivate (not delete), reset password (when rider app exists).

### 5.7 COD screen

- Summary cards: total due, collected, handed over, balance.
- Table per rider: delivered count, COD due, handed over, balance, last handover date, aging (days).
- Date range picker; default today.
- Action: record cash handover (amount, method, receipt number, note); requires confirmation dialog that shows the balance before and after.

### 5.8 Settlement screen

- Open batches per rider; button to create batch for a date range.
- Batch detail: list of ledger entries included, total, handovers linked, difference.
- Verification step for accounts: approve or reject with reason.
- Close batch prints a settlement receipt.

### 5.9 General UI rules

- Destructive actions (delete rider, reverse ledger) need typed confirmation.
- Status colours must be consistent across Orders and Rider modules.
- Show time relative ("2h ago") with full timestamp on hover.
- Empty states explain the next action.
- Bangla and English labels: keep a single label dictionary.
- Mobile: parcel list becomes cards; COD and rider profile stay usable on tablets.

---

## 6. QA Testing Checklist

Format: ID | Test | Expected result.

### 6.1 Rider

| ID | Test | Expected |
|---|---|---|
| R-01 | Create rider with name and phone | Rider created with status active |
| R-02 | Create rider without name | 400 "Rider name is required" |
| R-03 | Create rider with duplicate phone | 409, no duplicate row (after DB unique constraint) |
| R-04 | Update rider area and vehicle | Changes saved; updatedAt changed |
| R-05 | Deactivate rider | Status inactive; rider not in assign dropdown |
| R-06 | Delete rider with open parcels | Blocked or parcels reassigned first (per final rule) |
| R-07 | Delete rider with COD balance > 0 | Blocked with message |
| R-08 | Search rider by phone fragment | Matching riders returned |
| R-09 | Search with `%` or `_` | Literal match, not wildcard |

### 6.2 Assignment

| ID | Test | Expected |
|---|---|---|
| A-01 | Assign active rider to unassigned parcel | riderId, riderName, riderAssignedAt set; assignment row created |
| A-02 | Assign inactive rider | 400 "Active rider not found" |
| A-03 | Reassign to another rider | Old assignment closed; new opened; history shows both |
| A-04 | Unassign | riderId cleared; history row with reason |
| A-05 | Assign cancelled or incomplete order | 409 (after rule) |
| A-06 | Two admins assign same parcel at once | One succeeds; second gets 409 (optimistic lock) |
| A-07 | Assign with non-numeric rider id | 400, not 500 |
| A-08 | Bulk assign 50 parcels to one rider | All assigned in one transaction; partial failure reported per row |

### 6.3 Status

| ID | Test | Expected |
|---|---|---|
| S-01 | in_review to in_transit | Allowed; history row added |
| S-02 | delivered to in_review | 409 (blocked) |
| S-03 | Set delivered without proof | 422 (after rule) |
| S-04 | Set status to unknown value | 400 "Invalid parcel status" |
| S-05 | Status change on unassigned parcel | Allowed only for admin override with reason |
| S-06 | Failed attempt with reason | Attempt row created; attempt number increments |
| S-07 | Third failed attempt | Admin prompted for return decision |
| S-08 | Legacy value `failed` in DB | Read as returned with original preserved in history |
| S-09 | Status change by user without permission | 403 |

### 6.4 COD

| ID | Test | Expected |
|---|---|---|
| C-01 | Delivered order, full COD, no advance | COD due = totalBill |
| C-02 | Delivered order with advance | COD due = totalBill - advance |
| C-03 | Prepaid order (advance = total) | COD due = 0 |
| C-04 | Partial collection | Ledger row of type collected with amount collected; balance reflects |
| C-05 | Order changed after delivery | COD ledger unchanged; warning raised |
| C-06 | Negative balance (over-deposit) | Allowed only with confirmation; shown as credit |
| C-07 | Rider COD sum equals ledger sum | Matches to 2 decimals |
| C-08 | Concurrent deposits | Both recorded; balance correct |

### 6.5 Settlement

| ID | Test | Expected |
|---|---|---|
| ST-01 | Create settlement for date range | Batch created with included ledger rows |
| ST-02 | Include same ledger row twice | Prevented |
| ST-03 | Close batch with difference | Blocked unless difference is explained |
| ST-04 | Verify batch by same user who created it | Blocked (maker-checker) |
| ST-05 | Reverse a closed settlement | Creates reversal rows; original kept |
| ST-06 | Settlement report totals | Match ledger totals |

### 6.6 Search

| ID | Test | Expected |
|---|---|---|
| SE-01 | Search by order id | Exact result first |
| SE-02 | Search by phone with +880 prefix | Matches local format (normalisation) |
| SE-03 | Search with empty string | Full list, no error |
| SE-04 | Search with 200-character input | Truncated or rejected with 400 |
| SE-05 | Search by rider name | Parcels of that rider returned (after rider name search added) |

### 6.7 Filter

| ID | Test | Expected |
|---|---|---|
| F-01 | Status filter plus rider filter | Intersection |
| F-02 | Rider filter "unassigned" | Only riderId null |
| F-03 | Date range across month boundary | Inclusive both ends, in Asia/Dhaka |
| F-04 | Filter with page 2 then change filter | Page resets to 1 |
| F-05 | Counts card with filter applied | Counts reflect the filter (or are labelled as global) |

### 6.8 Permission

| ID | Test | Expected |
|---|---|---|
| P-01 | User without `rider_pickup` calls any rider endpoint | 403 |
| P-02 | Viewer role sees parcels but cannot assign | Assign button hidden and API returns 403 |
| P-03 | Accounts role can record settlement but not assign | Correct per matrix |
| P-04 | Super admin | Full access |
| P-05 | Permission removed while user is logged in | Next request denied (permission checked per request) |

### 6.9 Report

| ID | Test | Expected |
|---|---|---|
| RP-01 | Daily delivery report | Count equals delivered parcels that day |
| RP-02 | COD aging report | Buckets 0-1, 2-3, 4-7, 7+ days correct |
| RP-03 | Export CSV | Opens with UTF-8 BOM so Bangla is readable |
| RP-04 | Report for a rider with no data | Empty table with message, no error |

### 6.10 Security

| ID | Test | Expected |
|---|---|---|
| SEC-01 | SQL injection in search (`' OR 1=1 --`) | No change in results; no error leak |
| SEC-02 | XSS in rider name (`<script>`) | Stored as text; escaped on render |
| SEC-03 | Upload non-image as proof | Rejected by MIME and magic bytes check |
| SEC-04 | Upload oversized file | 413 |
| SEC-05 | Rate limit on deposit endpoint (20 requests in 10s) | Requests after limit get 429 |
| SEC-06 | Session expired | 401 and redirect to login |
| SEC-07 | Audit log after assign | Row with actor, before and after |
| SEC-08 | IDOR: change rider id in URL to other tenant | Not applicable today; test once multi-branch exists |

### 6.11 Performance

| ID | Test | Expected |
|---|---|---|
| PF-01 | Parcel list with 500,000 orders, page 1 | Response under 500 ms with indexes |
| PF-02 | Status counts on 500,000 orders | Under 300 ms; cached 30 s if needed |
| PF-03 | COD summary for 1 year of deliveries | Under 1 s; uses summary table, not full scan |
| PF-04 | 50 admins polling dashboard every 30 s | No error; p95 under 800 ms |
| PF-05 | Bulk assign 500 parcels | Completes under 5 s; no timeout |

---

## 7. Security Review and Improvements

| Area | Current | Recommendation |
|---|---|---|
| Role permission | One `rider_pickup` switch | Split: `rider.view`, `rider.manage`, `rider.assign`, `rider.status`, `rider.cod.view`, `rider.cod.collect`, `rider.settle`, `rider.settle.verify`, `rider.report` |
| Audit log | None | Append-only `audit_logs` written in the same transaction as the change; include IP, user agent, before and after |
| Soft delete | Riders only | Apply to riders, zones, settlements (status, not delete); never delete ledger rows |
| Encryption | None | Encrypt national id and bank account at rest (AES-256-GCM); keys in env or KMS; mask in UI (last 4 digits) |
| CSRF | Token-based API (depends on auth) | If cookie auth is used, enable SameSite=Strict and CSRF token on state-changing routes |
| Rate limit | None on rider routes | `express-rate-limit` on deposit, assign and status endpoints per user |
| SQL injection | Sequelize parameters (safe) | Keep parameterised queries; ban raw SQL concatenation in code review |
| XSS | React escapes by default | Never use `dangerouslySetInnerHTML` for notes; sanitise rich text if added |
| Session management | Existing auth | Idle timeout 30 min for admin; revoke sessions when user is deactivated; log new device logins |
| File upload | Not present | Allow-list types (jpg, png, pdf), magic-byte check, max 5 MB, store outside web root, randomised names, serve through signed URLs |
| Input validation | Manual | Adopt `zod` or `joi` per route; reject unknown fields |
| Secrets | `.env` in project | Keep out of repo (already ignored); rotate if shared |
| Maker-checker | None | Settlement verify by a different user; deposits above threshold need second approval |
| Data exposure | Rider phone and COD in list | Hide phone for roles without `rider.view`; mask partial phone in lists |

---

## 8. Roadmap

### Phase 1: Stabilise and secure (2 to 3 weeks)

Deliverables:
- Split permissions and map to existing roles (SEC1).
- Audit log table and write helper; wire all rider mutations (SEC2).
- Status transition rules and 409 on invalid transition (B1, B3).
- `rider_assignments` table and history on assign and reassign (B4, B5).
- `parcel_status_history` table (B1 audit).
- Deposit validation: max amount, required note, duplicate guard (SEC3).
- Indexes on orders (riderId, parcelStatus) and riders phone unique (DB2, DB4).
- Move runtime column additions into a migration (DB1).
- Input validation with zod on all rider routes (SEC5).
- Rider delete blocked when COD balance > 0 or open parcels exist (B6, B7).

### Phase 2: Delivery proof and COD ledger (3 to 4 weeks)

Deliverables:
- `delivery_attempts`, `failed_reasons`, failed reason UI.
- OTP delivery and `delivery_proofs` with photo upload (validated uploads).
- `cod_ledger` table; COD collected at delivery recorded as an event.
- `cod_settlements` and settlement batch UI (open, submitted, verified, closed).
- Maker-checker on settlement verification.
- Parcel detail drawer with timeline.
- Reports: daily delivery, COD aging, failed reasons; CSV export with BOM.

### Phase 3: Rider self-service and operations (4 to 6 weeks)

Deliverables:
- Rider mobile web app with login (linked to users table).
- Riders accept assignments, update status, submit OTP and photo.
- Rider dashboard and profile pages.
- Zones and zone-based auto-suggest on assign.
- Rider notifications (SMS and push).
- Bulk assign and bulk status with per-row results.
- Assignment board.
- Real-time updates over socket.io.

### Phase 4: Workforce and analytics (4 to 6 weeks)

Deliverables:
- Attendance with check-in and check-out.
- Performance metrics per rider.
- Commission rules by zone and value.
- Salary runs and payslips.
- Route planning (optional).
- SLA timers and late-delivery alerts.
- Rider blacklist and suspension with reason.
- Dispute and claim workflow.
- Scheduled reports by email.

### Implementation status (updated)

Phase 1 and Phase 2 backend are implemented. Admin UI for Phase 2 is wired. Verification so far: unit tests (`node --test tests/rider-rules.test.js tests/rider-validation.test.js tests/migration-runner.test.js tests/delivery-rules.test.js`, 50 pass) and an admin `vite build`. No end-to-end run against a live MySQL or real SMS yet.

Phase 1, done:
- Permissions split into `rider_view`, `rider_manage`, `rider_assign`, `rider_status`, `rider_cod_view`, `rider_cod_collect`, `rider_settle`, `rider_settle_verify`, `rider_report`. Legacy `rider_pickup` satisfies all of them.
- Reopening a delivered or returned parcel is restricted to superAdmin, with a required reason.
- Audit log (`RiderAuditLogs`, append-only), assignment history (`RiderAssignments`), status transition rules, deposit cap and duplicate guard, rider delete blocked when parcels are open or balance > 0.
- Migrations via `db/migrations/` runner (`SchemaMigrations` table) replace runtime column additions.
- Phone uniqueness enforced for active riders.

Phase 1, deviation: validation is dependency-free (`riderValidation.js`, `deliveryValidation.js`) instead of zod, because zod was not installed in the project.

Phase 2, done:
- `DeliveryAttempts` with failed reason codes; failed attempts after 3 tries flag `needsDecision`.
- OTP delivery (6 digits, HMAC-hashed, 10-minute TTL, 5 wrong tries, 60-second resend cooldown) and photo proof stored in a private directory (`PROOF_DIR`), served through an authenticated endpoint.
- Append-only `CodLedger` with signed amounts, reversals, adjustments, and settlement linkage. Balance = sum of rows.
- Settlements: `open` → `verified` (verifier must differ from creator; received amount must equal expected) → `closed`; `open` → `cancelled` releases the ledger rows.
- Parcel timeline (audits, attempts, ledger rows) in the admin drawer.
- Reports: daily, COD aging, failed reasons (JSON). Admin screens for settlements and reports.
- One-time backfill tools: `tools/backfillRiderAssignments.js`, `tools/backfillCodLedger.js` (dry run by default, `--apply` to write).

Phase 2, deviations and gaps:
- No `submitted` settlement state; the flow is open → verified → closed.
- CSV export with BOM is not implemented.
- Partial COD collection is not supported; the collected amount must equal the amount due.

Phase 3, backend done (rider app UI not started):
- Rider login: `Riders.userId` links a rider to a Users row (one rider per user, enforced in the service and by a unique index). Admin sets it through the normal rider create/update.
- Rider self-service API under `/riders/me`: profile and COD balance, own parcels, accept an assignment (`acceptedAt` is recorded, not required), own-parcel status change (only in transit and waiting for delivery), OTP, delivery attempts with photo, and timeline. Every parcel route checks the parcel belongs to the rider.
- Bulk assign and bulk status (`POST /riders/parcels/bulk-assign`, `/bulk-status`): max 200 parcels, duplicates removed, each parcel in its own transaction, response lists the failed parcels with the reason.
- Realtime: on assignment the linked rider gets a `rider:assigned` socket event (only if the rider app is connected), and an in-app notification (`rider_assignment`). Rider SMS: one SMS per assignment batch to the rider's phone, sent only when the SMS gateway is on and the "riderAssign" flag is not off. The in-app notification and the SMS are sent in separate try blocks.
- Zone suggestion: `GET /riders/suggest?area=&district=` ranks active riders by area match (exact, then partial, then none), then by open parcel count, then by name. There is no zone table; "zone" means the customer area text. Limit: area names are compared as typed, so spelling differences count as no match.
- Migration `20261220-rider-app-accounts` adds `Riders.userId` and `RiderAssignments.acceptedAt`.

Phase 3, rider app v1 (admin repo, `src/pages/rider/RiderAppPage.jsx`): a rider who logs in gets the rider app instead of the admin shell. It shows the COD balance, the rider's parcels (filters), accept, pickup, "arrived", and delivery (OTP or photo, or failed with a reason). It uses only `/riders/me/...`.

Phase 3, bulk assign admin screen (`src/pages/rider/BulkAssignDialog.jsx`, opened from the parcel list by ticking parcels): assigns or unassigns the ticked parcels, then lists the parcels that failed and why. Phase 3, bulk status admin screen (`src/pages/rider/BulkStatusDialog.jsx`, same parcel list): moves the ticked parcels to one status. Asks for a reason when marking delivered by hand or when any ticked parcel is closed. Only Super Admin can reopen closed parcels; failed parcels are listed with the reason.

Phase 3, rider dashboard and profile (done): the rider app has three tabs. Dashboard shows open, pickup, in-transit, today's delivered and failed parcels, and COD. Profile shows the rider's details and logs out.

Phase 3, live updates (done): admin parcel screens reload when a parcel changes (`parcel:changed` to admin and super admin sockets). A rider's app reloads when a parcel is assigned (`rider:assigned`). Limit: other staff with rider permissions only see changes after a refresh, and a rider is not told when a parcel is taken away from them.

Phase 3, bulk assign suggestions (done): the bulk assign dialog finds the most common customer area among the ticked parcels, shows the top 5 suggested riders as chips (name, open count, same or nearby area), and fills the rider select when one is clicked.

Phase 3, assignment board (done, `src/pages/rider/RiderBoardTab.jsx`, shown as the second tab of the Rider section with the rider list): one column per active rider plus Unassigned. Drag an open parcel onto a rider's column to assign it, or onto Unassigned to remove the rider. Each card also has a rider select as a fallback. The board reloads on `parcel:changed`. A parcel whose rider is no longer active goes to its own column so it does not disappear. Every move goes through the normal assign rules; a refused move shows the server message.

Phase 3, rider app timeline (done): each parcel card has an "ইতিহাস" button that opens the same timeline drawer as the admin parcel list, using `/riders/me/parcels/:id/timeline` and the rider photo route.

Phase 3, rider app offline use (done, basic): the last good `me` and parcel list are saved in localStorage (`rider-app:snapshot`). With no connection the app shows that snapshot with an "অফলাইন — শেষ আপডেট" banner. Actions (accept, pickup, delivery) still need the network and show "ইন্টারনেট সংযোগ নেই" when they fail that way. The app reloads when the browser goes online. Logout clears the snapshot, because it holds customer phone and address. No service worker: a cached app shell could keep an old build after a deploy.

Phase 3, rider app notice (done, in-app only): the rider app shows the title of each `notification:new` event for its user as a notice.

Phase 3, carry-over done later (see Web Push under Phase 5). Also not done: a rider is not told when a parcel is taken away from them, and the snapshot is read-only (no queued actions to send later).

### Phase 4 status

Done (backend, with pure-rule tests in `tests/rider-phase4.test.js`; admin and rider app UI wired):
- Suspension with a reason: `POST /riders/:id/suspend` `{ reason }` (min 5 characters). Refused while the rider has open parcels. The rider is stored as `inactive` with `suspendedAt` and `suspendedReason`, so assignment and the rider app already block them. `POST /riders/:id/reinstate` clears the fields. A plain edit cannot make a suspended rider active. Every change is in the audit log. Migration `20261221-rider-suspension`.
- Attendance: the rider checks in and out in the rider app profile (`POST /riders/me/check-in`, `/me/check-out`, `GET /me/shift`). Admin reads a rider's shifts with `GET /riders/:id/attendance?from&to`. One open shift at a time. Table `RiderAttendances` is created by boot sync (no migration needed).
- SLA and late alerts: `GET /riders/sla/late` lists open parcels past their limit since assignment. Pickup limit (in_review) defaults to 3 hours from assignment. Delivery limit (in transit or waiting) defaults to 24 hours from pickup; the pickup time comes from the parcel audit trail (status changed to in_transit). Without a pickup record, the delivery clock starts at assignment. Override with `RIDER_PICKUP_SLA_HOURS` and `RIDER_DELIVERY_SLA_HOURS`. The assignment board marks late parcels with "দেরি".
- Performance metrics per rider: `GET /riders/:id/metrics?from&to` (default last 30 days, max one year). Returns delivered and failed attempt counts, success rate, on-time rate (delivered within the delivery limit of assignment), COD collected, and average hours to deliver. Each attempt is matched to the latest assignment of the same parcel before it.

Phase 4b (configurable; demo values until the admin sets real ones):
- Settings: one object stored in `SiteSettings` (`settingType: rider_workforce`), edited in admin Rider Parcel & Rider Setting (`GET/PUT /riders/settings`). Sections: commission (per delivery, zone rates, value bonuses, % of value, failed penalty and the reason codes it applies to), payroll (base per period, attendance pay per day, minimum shift hours), claims (reasons, max amount, auto-approve limit), reports (recipients, daily or weekly, on/off). The server validates every save and records the change in the audit log. Demo values: 30 per delivery, Dhanmondi 40, bonus 10 for parcels of 1000 or more, base 5000, 100 per attendance day, claims up to 5000, reports off.
- Payroll: `POST /riders/payroll/runs` `{from, to}` builds a draft run from delivery attempts (commission), order value and area, and checked-in hours. A rider with no activity in the period gets no line. Each run keeps the config it used (`PayrollRuns`). `POST /riders/payroll/runs/:id/approve` makes it final; the creator cannot approve their own run. `GET /riders/payroll/runs/:id/export` downloads the payslips as CSV (with a BOM, so Excel reads Bengali). No PDF yet.
- Claims: `POST /riders/claims`, `GET /riders/claims?status=`, `POST /riders/claims/:id/decide` (reject needs a note). A claim is approved on creation when its amount is within the auto-approve limit. The creator of a claim cannot approve or reject it. `POST /riders/claims/:id/pay` marks an approved claim as paid; the person who approved it cannot pay it. Table `RiderClaims`. No evidence upload yet.
- Summary email: sent by a timer (`app/modules/rider/reportScheduler.worker.js`) only when `RIDER_REPORT_SCHEDULER=true`. It sends when reports are enabled, recipients are set, and the period has passed. `POST /riders/reports/run-due` runs the same check on demand; the admin "এখনই পাঠান" button uses it. Needs `SMTP_PASS`. Recipients are stored in the admin settings (not in code or env).
- Route: `GET /riders/:id/route` (admin) and `GET /riders/me/route` (rider app tab "রুট"). Pickups first, grouped by area (merchant location is not stored). Deliveries with a coordinate are ordered by nearest neighbour from the largest area; deliveries without one follow, grouped by area.

Phase 5: geocoding for route ordering.
- Customer addresses are looked up with OpenStreetMap Nominatim by `app/modules/rider/geocode.worker.js` (every 5 minutes, 25 orders per run, 1.1 seconds between requests, as the Nominatim policy asks). Only assigned, open orders are looked up. Results (`OrderGeocodes`: `ok`, `not_found` or `error`) are stored per order; an error is retried up to 3 times. Results outside Bangladesh are rejected.
- On by default. Turn it off with `GEOCODE_ENABLED=false`. Set `NOMINATIM_USER_AGENT` to a name that identifies the operator, as the Nominatim policy asks. The customer's address is sent to OpenStreetMap, so this is a third-party disclosure to weigh before enabling.
- Limit: the merchant's location is not stored, so pickups are not ordered by distance.

Web Push (rider notifications, Phase 3 carry-over):
- A rider turns notifications on in the rider app profile (card "Notification"). The browser asks permission, subscribes with the server's VAPID public key, and sends the subscription to `POST /riders/me/push/subscription`. `DELETE` with the endpoint turns it off. `GET /riders/me/push/key` gives the public key (null when not configured).
- When parcels are assigned (single or bulk), the rider gets a push on every browser they subscribed ("নতুন parcel"). The push is sent after the assignment; a failed push never fails the assignment. A subscription the push service reports as gone (404/410) is deleted.
- Table `PushSubscriptions` (one row per browser, unique by endpoint hash). Created by boot sync.
- Off until the server has three env values: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` contact). Generate the pair once with `npx web-push generate-vapid-keys` and keep the private key secret. Without them nothing is sent and the card says notifications are off.
- Service worker: `rider-sw.js` (admin public folder). It shows the message and opens the rider app on click.
- Limit: only the assignment event sends a push. Status changes and the parcel taken away from a rider do not. The app must be served over https (or localhost) for the browser to allow push.
- Tested: pure rules and service with fake models (`tests/rider-push.test.js`); the rider card in a browser with the browser push API stubbed (no real push service was reached).

Not verified against a real database or the live Nominatim service yet (only pure-rule and fake-model tests so far). Run a staging check first: backend boot and table sync, the SLA late list, a payroll run, and one geocode run.

Still not done:
- Dispute workflow beyond claims: appeal, and evidence upload on claims.
- Payslip PDF and salary payment (the CSV export is the only payroll output).

---

## 9. Best Practices (Node.js, Express, Sequelize, MySQL, React)

### 9.1 Backend

- Keep the layered style already in place: routes, controller, service, model. Services hold all rules; controllers only map HTTP.
- Validate every request with a schema; never trust `req.body` shape.
- Wrap multi-table changes in `sequelize.transaction()`; pass the transaction through every call.
- Use `findByPk` plus a `version` column or `updatedAt` check for optimistic locking on assignment.
- Pass `req.user` into services for audit; do not read it from globals.
- Return consistent errors: 400 validation, 401 auth, 403 permission, 404 not found, 409 state conflict, 422 business rule, 429 rate limit.
- Put money in `DECIMAL`, do arithmetic in the database where possible, round only on output.
- Avoid N+1: use `include` or grouped queries for rider names and counts.
- Use `attributes` to limit columns on list endpoints (already done in `listParcels`).
- Add pagination to every list endpoint, including `listRiders` and `getCollections`.
- Keep migrations versioned with `sequelize-cli` or umzug; no `ALTER` at app start.
- Log with request id; never log phone numbers or OTP in full.
- Test services with a real MySQL test database, not only mocks, for transactions and indexes.

### 9.2 Frontend (React admin)

- Keep server state in a data layer (React Query or SWR); do not copy lists into local state.
- Debounce search (300 ms) and send filters in the URL so refresh keeps the view.
- Use one status-to-colour map shared by all modules.
- Disable submit buttons while a request runs; show the server message on error.
- Use optimistic UI only for low-risk actions (not COD).
- Show permission-aware controls: hide and also block on the server.
- Split large tab components into smaller files; keep money formatting in one helper.

### 9.3 Database

- One migration per change; never edit a shipped migration.
- Index every foreign key and every column in a common WHERE or ORDER BY.
- Use `utf8mb4` for Bangla names and notes.
- Backup daily and test restore monthly.
- Use read replicas for reports when volume grows.

### 9.4 Operations

- Separate environments (dev, staging, production) with separate databases.
- Feature flags for new rider workflow, so it can be rolled out per zone.
- Monitor p95 latency and error rate on rider endpoints.

---

## 10. Production Ready Courier Rider Management Blueprint

### 10.1 Architecture

```
+-------------------+        +---------------------+        +------------------+
| Admin Panel (React)|  --->  | Express API         |  --->  | MySQL            |
| Rider modules      |  REST  | rider module        |  SQL   | riders, orders,  |
+-------------------+        | audit, validation    |        | ledger, audit    |
                              +----------+----------+        +------------------+
+-------------------+                   |
| Rider App (PWA)   |  ----REST/WS----->+
| login, OTP, photo |                   |
+-------------------+        +----------v----------+
                              | Object storage      |  (proof photos, documents; signed URLs)
                              +---------------------+
                              | Notification worker |  (SMS, push; queue)
                              +---------------------+
```

### 10.2 Core domain rules (summary)

| # | Rule |
|---|---|
| R1 | A parcel has at most one current assignment. History is kept in `rider_assignments`. |
| R2 | A status change must be a valid transition in section 2.4. Invalid transitions return 409. |
| R3 | Delivered requires an OTP or proof and creates exactly one COD `collected` ledger row. |
| R4 | COD ledger rows are immutable. Corrections are new rows. |
| R5 | A rider cannot be deleted while open parcels or a non-zero COD balance exist. |
| R6 | A settlement is verified by someone other than its creator. |
| R7 | Every mutation writes an audit row in the same transaction. |
| R8 | Money is `DECIMAL(12,2)`; all times are stored in UTC. |

### 10.3 Permission matrix

| Permission | Admin | Rider Manager | Dispatcher | Accounts | Viewer |
|---|---|---|---|---|---|
| rider.view | yes | yes | yes | yes | yes |
| rider.manage | yes | yes | no | no | no |
| rider.assign | yes | yes | yes | no | no |
| rider.status | yes | yes | yes | no | no |
| rider.cod.view | yes | yes | no | yes | yes |
| rider.cod.collect | yes | no | no | no | no |
| rider.settle | yes | no | no | yes | no |
| rider.settle.verify | yes | no | no | yes (different user) | no |
| rider.report | yes | yes | no | yes | yes |

Roles are examples; map them to the existing `rolePermission` module.

### 10.4 Key screens

| Screen | Purpose | Primary action |
|---|---|---|
| Dashboard | Daily health | Open alerts |
| Parcels | Work queue | Assign, change status |
| Rider list | Roster | Add, edit, deactivate |
| Rider profile | Detail per rider | Review COD, timeline |
| COD ledger | Money events | Record handover |
| Settlements | Batch closing | Create, verify, close |
| Reports | Analysis | Export |
| Settings | Config | Zones, reasons, rules |

### 10.5 Non-functional requirements

| Requirement | Target |
|---|---|
| Availability | 99.5% monthly |
| Parcel list p95 | under 500 ms at 500k orders |
| Audit retention | 5 years |
| Backup | daily, 30-day retention, monthly restore test |
| Data residency | Bangladesh-hosted database |
| Accessibility | WCAG AA contrast, keyboard navigation |
| Localisation | Bangla and English labels |
| Browser support | latest two versions of Chrome, Edge, Firefox; Android Chrome for rider app |

### 10.6 Definition of done for a release

- All P1 items in Phase 1 have tests from section 6.
- No open high severity items in section 7.
- Migrations tested on a copy of production data.
- Audit rows verified for each mutation.
- Rollback plan documented for each migration.

### 10.7 Open decisions for the product owner

1. Should riders be allowed to delete their own parcel status, or only move forward?
2. Is an admin allowed to force a status (override), and who can do that?
3. Can COD be collected partially at the door? If yes, how is the rest followed up?
4. What is the COD limit per rider before the system blocks new assignments?
5. Are rider commissions paid on delivered parcels only, or also on returns?
6. Which SMS and push provider will be used for rider notifications?
7. Is multi-branch or multi-warehouse needed in the next 12 months? (Affects tenant and zone design.)
