# Call Center — পরিকল্পনা

**অবস্থা:** পরিকল্পনা। এই ধাপে কোনো কোড বদলানো হয়নি।
**ভিত্তি:** repo পড়ে যাচাই করা তথ্য। যেখানে নিশ্চিত হইনি, সেখানে "নিশ্চিত নয়" লেখা আছে।

---

## ১. বর্তমান প্রজেক্টের অবস্থা

### ১.১ Repo কাঠামো (গুরুত্বপূর্ণ সংশোধন)

প্যানেলটি একটি repo-তে নেই। তিনটি আলাদা folder:

| Folder | কী | Git |
|---|---|---|
| `E:\dailyfoodhut\dailyfoodhut-backend` | Express API (এই repo) | হ্যাঁ |
| `E:\dailyfoodhut\dailyfoodhut-admin` | Admin panel (React) | **না** |
| `E:\dailyfoodhut\dailyfoodhut-frontend` | Customer website (Next.js) | — |

Admin UI-র পরিবর্তন backend repo-তে হবে না। এই পরিকল্পনায় backend ও admin-এর পরিবর্তন আলাদা করে লেখা হয়েছে।

### ১.২ প্রশ্ন ১ — Tech stack

- **Backend:** Node.js (`.nvmrc` = 20; `package.json` engines `>=18`), Express 4, Sequelize 6, dialect `mysql` (mysql2)। Entry point `server.js`।
- **Database:** MySQL/MariaDB। কোয়েরিতে `JSON_EXTRACT`, `REGEXP_REPLACE` ব্যবহার হয়। `db/db.js`-এ `timezone: "+06:00"` এবং pool `max: 3`।
- **Admin:** React 19, Vite 8, Tailwind 3, react-router-dom 7, socket.io-client। Build: `vite build` → `dist/`। `dist/` কীভাবে serve হয়, repo থেকে বোঝা যায় না।
- **Customer site:** Next.js 16, React 19, TypeScript।
- **Order list:** Server-rendered table নয়। React component (`dailyfoodhut-admin/src/pages/OrdersPage.jsx`), যা backend API থেকে ডেটা আনে।

### ১.৩ প্রশ্ন ২ — টেবিল ও স্ট্যাটাস

**Orders** (Sequelize model `Order`, কোনো explicit `tableName` নেই → Sequelize default নাম, সম্ভবত `Orders`। DB-তে যাচাই করা যায়নি।)

গুরুত্বপূর্ণ কলাম: `Id`, `orderId` (unique, `DFH-000039` ধরনের), `customerName`, `customerPhone`, `customerArea`, `customerDistrict`, `productName`, `quantity`, `totalBill`, `advance`, `courier`, `orderSource` (free text, STRING 100), `status` (STRING 64), `note` (TEXT, JSON), `assignedEmployeeId`, `assignedEmployeeName`, `assignedById`, `assignedByName`, `assignedAt`, `stockLedger` (JSON), `deletedAt` (paranoid)।

**Items আলাদা টেবিলে নেই।** Product লাইনগুলো `Order.note` JSON-এর `items` array-তে থাকে (`name`, `variant`, `qty`, `price`, `image`...)। `Order.note` JSON-এ আরও থাকে: `customerAddress`, `paymentMethod`, `paymentStatus`, `statusHistory` (সর্বোচ্চ ২০টি), `adminNotes`, `customerNote`, `courierIntegration`।

**Customers** (`tableName: "Customers"`): `Id`, `phone` (unique), `name`, `address`, `district`, `note`, `status` (default `Active`), `lastOrderAt`, `referredById`।

**Users** (model `User`): `FirstName`, `LastName`, `Email`, `Phone`, `role`, `status`, `permissionOverrides` (JSON), `orderDistribution`, `deletedAt`।

**স্ট্যাটাস দুই স্তরে:**
1. **Code-এর fixed তালিকা** (`app/modules/order/order.constants.js`): `pre_order`, `pending`, `packaging`, `confirmed`, `cancelled`, `returned`, `return_received`, `on_hold`, `in_courier`, `delivered`, `incomplete`। DB-তে `status` কলাম একটি সাধারণ STRING, DB enum নয়।
2. **DB-তে custom স্ট্যাটাস** (`OrderStatus` model; কলাম `name`, `showAfter`, `deletedAt`)। Key হয় `name`-এর slug (যেমন `Call Receive kore Nah` → `call_receive_kore_nah`)।

> ⚠️ আপনার তালিকার "Call Receive kore Nah", "Waiting For Product", "Hand Delivery", "Pending Return", "Courier Pickup / Sales", "Others" — এগুলো repo-তে hard-code নেই। এগুলো `OrderStatus` টেবিলের row হতে পারে। DB-তে যেতে না পারায় এটি যাচাই করা যায়নি। এটি নিশ্চিত হওয়া দরকার।

**Badge সংখ্যা:** `GET /orders/status-counts` রুট আছে (`order.routes.js`)। গণনার SQL পড়া হয়নি।

### ১.৪ প্রশ্ন ৩ — Order list-এর ফাইল, API ও ফোন বাটন

- **Admin UI:** `dailyfoodhut-admin/src/pages/OrdersPage.jsx` (এছাড়া `EditOrderPage.jsx`)।
- **API:** `GET /orders` → `OrderController.getOrders` (`order.routes.js`, লাইন ৮৪)। Filter লজিক `app/modules/order/orderFilters.js`।
- **ফোন বাটন:** `OrdersPage.jsx`-এর `getWhatsappUrl` (`https://wa.me/880…`) ও `getPhoneCallUrl` (`tel:+880…`)। সবুজ ফোন বাটন একটি `tel:` লিংক। এটি মোবাইলের dialer খোলে; ব্রাউজার থেকে কল হয় না।

### ১.৫ প্রশ্ন ৪ — স্ট্যাটাস বদল, log, hook, SMS

- **একক বদল:** `updateOrderStatusInDB(id, status, actorUserId)` (`order.service.js`, ~লাইন ২৬৯৪)। প্রথমে `validateOrderStatus`, তারপর `order.update({ status })`, তারপর `NotificationService.createForRoles` (superAdmin, admin, cs, logistics)। Actor বাদ যায়।
- **Bulk বদল:** `bulkOrderActionInDB` (action `status`)।
- **History hook:** `registerOrderStatusHistoryHook` (`orderStatusHistory.js`)। `beforeUpdate`-এ স্ট্যাটাস বদলালে `note.statusHistory`-তে `{from, to, at}` যোগ হয়; সর্বোচ্চ ২০টি।
- **SMS:** `updateOrderStatusInDB`-তে SMS নেই। SMS যায় শুধু নতুন order-এ (`orderConfirm`) এবং ম্যানুয়াল "Send SMS"-এ।
- **অন্য hook:** `registerErpSyncHooks`, `registerCustomerSyncHooks`, `registerOrderStockHooks` আছে। এগুলো কখন চলে, পুরোটা trace করা হয়নি।

### ১.৬ প্রশ্ন ৫ — NOTES

আলাদা notes টেবিল নেই। তিনটি জায়গা:
1. **Order-এর admin note:** `Order.note` JSON → `adminNotes` (array)। "Delete Notes" bulk action (`delete_notes`, `order.service.js` ~লাইন ১৭৩৬) এটি মুছে দেয়।
2. **Customer-এর note:** `Customers.note`।
3. **Customer-লেখা note:** `Order.note` JSON → `customerNote`।

Admin-এর NOTES কলামটি কোনটি দেখায়, তা পুরোটা পড়া হয়নি।

### ১.৭ প্রশ্ন ৬ — Assign ও permission

- **Assign:** `Orders.assignedEmployeeId` ও সংশ্লিষ্ট কলাম। Assignee তালিকা `GET /orders/assignees` (superAdmin, admin)। Assign `POST /orders/assign` (superAdmin, admin)।
- **Role** (`app/enums/user.js`): `superAdmin`, `admin`, `marketer`, `leader`, `inventor`, `accountant`, `logistics`, `up`, `cs`, `staff`, `employee`, `user`, `rider`।
- **Permission দুই স্তরে:**
  1. `auth(...roles)` — JWT যাচাই এবং role তালিকা (`middlewares/auth.js`)।
  2. `requireMenuPermission(key)` — `RolePermission` টেবিল; DB-তে row না থাকলে `app/config/roleMenuPermissions.js`-এর default। Menu key `app/enums/menuPermissions.js`-এ। ব্যক্তিগত override `User.permissionOverrides`-এ।
- কিছু route role-তালিকা দিয়ে, কিছু menu key দিয়ে চেক করে। নতুন call center-এ menu key ব্যবহার করা উচিত।

### ১.৮ প্রশ্ন ৭ — SMS, Steadfast, Pathao, queue

- **SMS:** `app/modules/smsMarketing/smsMarketing.service.js`। Gateway: `ssl_wireless`, `bdbulksms`, `twilio`। Setting `SiteSetting` (`settingType: "sms_gateway"`)।
- **Steadfast ও Pathao:** `app/modules/integration/integration.service.js` (API কল), `order.controller.js` ও `order.routes.js` (`/orders/courier/steadfast/*`, `/orders/courier/pathao/*`)।
- **Background worker:** `courierSync.worker.js` — প্রতি ৫ মিনিটে `in_courier`/`on_hold` এবং courier Steadfast/Pathao এমন order ধরে status sync করে।
- **Queue:** Redis, Bull, node-cron নেই। সব worker হলো `setInterval`-ভিত্তিক, যেগুলো `server.js`-এর `listen` callback-এ শুরু হয় (লাইন ৪০০–৪০৬)। সবগুলো একই Node process-এ চলে।
- **অর্ডার তৈরির পর SMS:** `sendOrderReceivedSms` — fire-and-forget (অপেক্ষা করে না)।

### ১.৯ প্রশ্ন ৮ — Settings ও .env

- **Settings:** `SiteSetting` টেবিল, `settingType` key + `data` JSON। উদাহরণ: `sms_gateway`, `sms_groups`, `order_block`। Service: `SiteSettingService.getByType` / `getPublic`।
- **.env:** `server.js` ও `db/db.js`-এ `dotenv.config()`। `.gitignore`-এ আছে। `.env.example` আছে।
- **.env-এর key-এর নাম** (মান এখানে লেখা হয়নি): `DB_*`, `TOKEN_SECRET`, `REFRESH_SECRET`, `NODE_ENV`, `ALLOWED_ORIGINS`, `SMTP_*`, `APP_*`, `UPLOAD_DIR`, `META_GRAPH_API_VERSION`, `GOOGLE_ADS_*`, `PROXY_SECRET`, `TRUST_PROXY_HOPS`, `WOOCOMMERCE_*`।
- **নতুন call-এর key** `.env` ও `.env.example`-এ যাবে (মান ছাড়া placeholder)।

### ১.১০ প্রশ্ন ৯ — Real-time ও notification

- **Socket.IO আছে:** `app/realtime/socket.js`। Handshake-এ JWT; room `user:{Id}`, `role:{role}`, `conversation:{id}`। Helper: `emitToUser`, `emitToRole`।
- **Notification bell:** `Notification` টেবিল (`userId`, `title`, `message`, `type`, `priority`, `url`, `data`, `isRead`)। নতুন row হলে `emitToUser(userId, "notification:new", …)` — socket দিয়ে সরাসরি পৌঁছায়।
- **Rider app:** `riderRealtime.js` → `emitToRole(…, "parcel:changed")`; admin `ParcelTab.jsx` এটি শোনে।
- **Courier status:** polling, webhook নয়।

### ১.১১ প্রশ্ন ১০ — Host ও deploy

- **Backend:** `npm start` = `node server.js`। কোনো build step নেই। `.env` comment অনুযায়ী Hostinger Node.js app; Environment Variables panel-এ সেট হয়। প্রতি deploy-এ app folder `hbuilds/`-এর নিচে rebuild হয়, তাই uploads যেতে হবে `UPLOAD_DIR`-এ (app folder-এর বাইরে)।
- **DB:** remote MySQL (`DB_HOST`, Hostinger)।
- **Admin:** `vite build` → `dist/`। কোথায় host হয়, তা নিশ্চিত নয়।
- **Customer site:** Next.js, backend-কে proxy করে (`PROXY_SECRET` দিয়ে)।

---

## ২. আমার অনুমান থেকে ভিন্ন যা পাওয়া গেছে

1. প্যানেল একটি repo-তে নেই; admin-এ git নেই।
2. অর্ডারের item আলাদা টেবিলে নেই, `note` JSON-এ।
3. স্ট্যাটাসের অনেক নাম code-এ নেই; DB-র `OrderStatus`-এ থাকতে পারে।
4. ফোন বাটন `tel:` — ব্রাউজারে কল হয় না।
5. DB pool `max: 3`। Call center-এর ARI event, call log ও auto call একসাথে চললে connection কম পড়তে পারে।
6. Worker সব এক process-এ। একাধিক instance চালালে auto call দু'বার যেতে পারে।
7. Phone normalization একাধিক জায়গায় আলাদা আলাদাভাবে লেখা (`smsMarketing`, `order`, `customer`, `riderValidation`, `siteSetting`)। নিয়মগুলো মেলে না।
8. Order খোঁজার phone expression `RIGHT(REGEXP_REPLACE(...), 10)` — index ব্যবহার করতে পারে না। Order বাড়লে ধীর হবে।
9. এখন কোনো call-সংক্রান্ত code নেই (Asterisk, SIP, JsSIP, call log — কিছুই নেই)।

---

## ৩. পরিকল্পনা

### ৩.১ Architecture

```
Browser (Admin, JsSIP over WSS)  ──┐
                                    ├── Asterisk VPS (PJSIP + WebRTC + ARI)
Backend (Express, ARI client) ──────┘          │
        │                                      └── SIP trunk (IPTSP) ── PSTN
        ├── MySQL (calls, callbacks, auto_call_jobs)
        └── Socket.IO → Admin (call:incoming, call:updated)
```

- Asterisk আলাদা VPS-এ। Hostinger Node hosting-এ Asterisk চালানো যাবে না।
- Backend ARI REST + WebSocket events-এর মাধ্যমে Asterisk-এর সাথে কথা বলে।
- ARI-তে ব্যবহারকারীর Stasis app থাকবে: যেমন `dfh-call`।

### ৩.২ Click-to-call (প্রস্তাবিত: মডেল A)

1. Agent অর্ডার লিস্টে নম্বরের পাশের 📞 চাপে।
2. Admin-এর softphone (JsSIP) Agent-এর WebRTC extension-এ ring করে।
3. Backend ARI `originate` করে কাস্টমারকে কোম্পানির `096xx` caller ID দিয়ে।
4. কাস্টমার ধরলে Agent-এর সাথে bridge হয়।
5. `calls`-এ row তৈরি হয়; কল শেষে `endedAt`, `durationSec` আপডেট।

বিকল্প **মডেল B:** প্রথমে Agent-এর মোবাইলে ring। Setup সহজ (WebRTC লাগে না), তবে Agent-এর মোবাইলের খরচ বাড়ে।

### ৩.৩ Inbound (কাস্টমার 096xx-এ কল দিলে)

1. Trunk → Asterisk → Stasis app → ARI `StasisStart` event।
2. Backend caller number-কে `8801XXXXXXXXX`-এ normalize করে।
3. `Customers` ও `Orders` থেকে তাঁর সব order ও note খোঁজে।
4. `call:incoming` event `role:cs` room-এ পাঠায় (screen pop)।
5. কেউ না ধরলে `callbacks`-এ row (মিসড কল)।

### ৩.৪ Auto Call (নতুন order-এ নিশ্চিতকরণ কল)

1. নতুন website order তৈরির পর `auto_call_jobs`-এ row (order-এর hook, `sendOrderReceivedSms`-এর পাশে)।
2. নতুন worker (`courierSync.worker.js`-এর মতো `setInterval` pattern) `nextAttemptAt <= now` ও Dhaka সময়সীমার মধ্যে job নেয়।
3. ARI originate → কাস্টমার ধরলে বাংলা prompt চলে (WAV ফাইল)।
4. DTMF: **১** → Confirmed, **২** → Cancelled, **৩** → Agent queue-তে bridge।
5. বাতিল (২) নিশ্চিত করতে আরেকটি চাপ চাওয়া যেতে পারে — এটি প্রস্তাব।
6. স্ট্যাটাস বদল সবসময় `updateOrderStatusInDB` দিয়ে, যাতে history ও notification থাকে।
7. Retry সংখ্যা ও সময় setting থেকে আসবে।

### ৩.৫ নতুন টেবিল (migration, idempotent)

নতুন ফাইল: `db/migrations/20261223-call-center.js`। Runner `SchemaMigrations`-এ id রাখে; migration দু'বার চালালেও নিরাপদ হওয়া উচিত (`createTable` আগে `describeTable` দিয়ে check)।

**1. `calls`**

| কলাম | ধরন | নোট |
|---|---|---|
| `Id` | INT PK | |
| `direction` | STRING(16) | `inbound` / `outbound` / `auto` |
| `purpose` | STRING(32) | `manual` / `auto_confirm` / `callback` |
| `orderId` | INT NULL, FK → Orders.Id (ON DELETE SET NULL) | index |
| `customerPhone` | STRING(20) | normalized `8801…`; index `(customerPhone, startedAt)` |
| `agentUserId` | INT NULL, FK → Users.Id | index |
| `providerCallId` | STRING(128) UNIQUE | ARI channel id |
| `status` | STRING(32) | `initiated`, `ringing`, `answered`, `completed`, `no_answer`, `busy`, `failed`, `cancelled` |
| `disposition` | STRING(32) NULL | `ধরেনি`, `কথা হয়েছে`, `ভুল নম্বর` … (setting থেকে) |
| `startedAt`, `answeredAt`, `endedAt` | DATETIME | UTC-তে রাখা; দেখানো Asia/Dhaka |
| `durationSec` | INT | |
| `recordingPath` | STRING(500) NULL | `UPLOAD_DIR`-এর মতো আলাদা folder |
| `note` | TEXT | Agent-এর কলের নোট |
| `createdAt`, `updatedAt` | | |

**2. `callbacks`** (মিসড কল ও কলব্যাক)

`Id`, `phone`, `orderId` NULL, `callLogId` NULL, `status` (`open` / `in_progress` / `done`), `assignedAgentId` NULL, `dueAt`, `createdAt`, `closedAt`।

**3. `auto_call_jobs`**

`Id`, `orderId` (index), `attempts` INT, `nextAttemptAt` DATETIME, `state` (`pending` / `done` / `failed` / `handed_to_agent`), `lastResult` STRING(32), `digit` STRING(4) NULL, `createdAt`, `updatedAt`।
- Duplicate job রোধে `orderId`-তে unique constraint — একাধিক instance-এর বিরুদ্ধে সুরক্ষা।

**4. `CallAnalysis`** (Phase 6)

`callLogId` PK/FK, `transcript` TEXT, `summary` TEXT, `sentiment` STRING(16), `score` INT, `json` JSON, `createdAt`।

**বিদ্যমান টেবিলে পরিবর্তন:**
- আবশ্যক নয়। Link হবে `orderId` ও `customerPhone`-এ।
- ঐচ্ছিক কিন্তু সুপারিশকৃত: `Orders.customerPhoneNorm` (STRING 20, index)। Migration-এ যোগ করে ধাপে ধাপে backfill। এতে phone খোঁজা দ্রুত হবে। এটি Orders টেবিলে additive পরিবর্তন।

**Setting (`SiteSetting`, `settingType: "call_center"`):** `enabled`, `companyCallerId` (096xx), `dispositions` (তালিকা), `autoCall` (`enabled`, `retryCount`, `retryIntervalMin`, `dhakaWindow`), `dtmfMap`। গোপন তথ্য (SIP/ARI password) শুধু `.env`-এ, setting-এ নয়।

### ৩.৬ বদলানো ফাইল

**Backend (এই repo):**

| ফাইল | পরিবর্তন |
|---|---|
| `db/migrations/20261223-call-center.js` | নতুন — টেবিল |
| `app/modules/callCenter/` (নতুন folder) | `callCenter.routes.js`, `.controller.js`, `.service.js`, `ari.client.js`, `autoCall.worker.js`, `phone.js`, `callCenter.model.js` |
| `server.js` | নতুন route যোগ; `listen`-এর পর ARI ও autoCall worker চালু; shutdown-এ বন্ধ |
| `app/modules/order/order.service.js` | নতুন order-এ auto_call_jobs তৈরির hook (`sendOrderReceivedSms`-এর পাশে); `updateOrderStatusInDB` ব্যবহার, নতুন কিছু নয় |
| `app/enums/menuPermissions.js` | `CALL_CENTER: "call_center"` যোগ |
| `app/config/roleMenuPermissions.js` | `admin`, `superAdmin`, `cs`-এর জন্য default |
| `app/realtime/socket.js` | বদল নয়; `emitToRole`/`emitToUser` ব্যবহার |
| `.env`, `.env.example` | `ARI_URL`, `ARI_USER`, `ARI_PASSWORD`, `ARI_APP`, `CALLER_ID`, `CALL_RECORDING_DIR`, `CALL_ENABLED` |
| `db/db.js` | `pool.max` 3 → বাড়ানো হবে কিনা জানতে হবে (ঝুঁকি দেখুন) |
| `package.json` | `ari-client` (বা axios + ws) যোগ — সিদ্ধান্ত লাগবে |
| `tests/call-phone.test.js` | নতুন — phone normalize-এর test |

**Admin (`E:\dailyfoodhut\dailyfoodhut-admin`):**

| ফাইল | পরিবর্তন |
|---|---|
| `src/components/Sidebar.jsx` | "Call Center" menu, `can('call_center')` |
| `src/App.jsx` | নতুন page-এর routing (`ip_block`-এর মতো pattern) |
| `src/pages/callCenter/CallCenterPage.jsx` | নতুন — ট্যাব: কল ইতিহাস, মিসড/কলব্যাক, Auto Call, রিপোর্ট |
| `src/components/SoftPhone.jsx` | নতুন — JsSIP wrapper, ভাসমান প্যানেল |
| `src/hooks/useCallSocket.js` | নতুন — `call:incoming` শোনে |
| `src/services/callCenterService.js` | নতুন — API wrapper |
| `src/pages/OrdersPage.jsx` | NAME & NUMBER ঘরে 📞 বাটন (`tel:` বদল বা পাশে যোগ) |
| `src/pages/EditOrderPage.jsx` | অর্ডার খোলা থাকলে কলের ইতিহাস ও নোট |
| `package.json` | `jssip` যোগ |

UI: সবুজ-কমলা থিম, বাটনের বর্তমান ধরন অনুসরণ। নতুন লেখা বাংলায়, স্ট্যাটাসের নাম ইংরেজিতে।

**Customer site:** Phase 1-এ কোনো বদল নেই।

### ৩.৭ কলের ফলাফল ↔ অর্ডার স্ট্যাটাস (প্রস্তাব)

| কলের ফলাফল | `calls.status` | অর্ডার স্ট্যাটাস | কে বদলাবে |
|---|---|---|---|
| ধরেনি / busy | `no_answer` / `busy` | "Call Receive kore Nah" (যদি DB-তে থাকে) | Agent (ডিফল্ট); auto চাইলে setting-এ |
| কথা হয়েছে, নিশ্চিত | `completed` | Confirmed | Agent |
| কথা হয়েছে, বাতিল | `completed` | Cancelled + কারণ | Agent |
| Auto: ১ চাপ | `completed` | Confirmed | স্বয়ংক্রিয় (setting) |
| Auto: ২ চাপ | `completed` | Cancelled | স্বয়ংক্রিয় (নিশ্চিতকরণের পর) |
| Auto: ৩ চাপ | `completed` | পরিবর্তন নেই | Agent queue-তে |
| ভুল নম্বর | `failed` | On Hold | Agent |

নীতি: স্ট্যাটাস বদল সবসময় `updateOrderStatusInDB` দিয়ে। ডিফল্টে কোনো স্ট্যাটাস স্বয়ংক্রিয়ভাবে বদলাবে না।

### ৩.৮ ধাপ ও টেস্ট

| ধাপ | কাজ | টেস্ট |
|---|---|---|
| **০. Telephony** | Asterisk VPS, PJSIP, WebRTC transport (WSS), IPTSP trunk, ARI সেটআপ | Asterisk CLI দিয়ে test call; ARI `GET /ari/asterisk/info` |
| **১. Click-to-call** | Migration, `calls`, ARI originate, softphone | Migration দুবার চালিয়ে দেখা; কল দিলে `calls` row; `node --test tests/*.test.js` |
| **২. Inbound** | Stasis app, caller lookup, `call:incoming` | ARI event replay; দুই browser-এ socket event পাওয়া |
| **৩. ইতিহাস ও কলব্যাক** | অর্ডারে কলের timeline, `callbacks` | UI-তে কল দেখা; মিসড কল তালিকায় ওঠা |
| **৪. Auto Call** | Worker, DTMF, বাংলা prompt, retry | নিজের নম্বরে sandbox test; retry সীমা; Dhaka সময় |
| **৫. রিপোর্ট** | Agent-এর কল সংখ্যা, গড় সময়, disposition | Report সংখ্যা হাতে মেলানো |
| **৬. AI** | Recording → transcript → summary, score | নমুনা কলে যাচাই; খরচ হিসাব |

Admin-এ প্রতি ধাপে: `npm run build` ও `npm run lint`।
Backend-এ প্রতি ধাপে: `node --test tests/*.test.js`, ও `npm run dev` দিয়ে স্থানীয় চালু।

---

## ৪. ঝুঁকি

1. **খরচ ও trunk সীমা:** প্রতি মিনিটের খরচ; একসাথে কতটি channel। IPTSP-র সীমা জানা দরকার।
2. **Caller ID ও নিয়ন্ত্রক অনুমোদন:** `096xx` থেকে outbound কল দিতে অনুমোদন লাগতে পারে। IPTSP-র সাথে নিশ্চিত করুন।
3. **Recording ও গোপনীয়তা:** কাস্টমারের ফোন ও কথোপকথন। Recording কতদিন রাখা হবে, কাস্টমারকে জানানো হবে কিনা, কে দেখতে পারবে — নীতি লাগবে। Recording app folder-এর বাইরে, সীমিত অ্যাক্সেসে।
4. **WebRTC:** Admin-এর HTTPS দরকার; WSS দরকার; মাইক্রোফোনের অনুমতি। Agent NAT-এর পেছনে থাকলে TURN server লাগতে পারে।
5. **Asterisk নিরাপত্তা:** ARI পাবলিক ইন্টারনেটে খোলা রাখা যাবে না (firewall/IP allowlist)। SIP brute-force সুরক্ষা (fail2ban)। Toll fraud — trunk-এ outbound সীমা।
6. **একাধিক instance:** Worker এক process-এ। Auto call-এ `auto_call_jobs.orderId` unique রাখা জরুরি। Hostinger deploy-এর সময় restart হলে ARI session হারাতে পারে — ওঠানামা হ্যান্ডেল করতে হবে।
7. **DB pool (`max: 3`):** ARI event ও log লেখা একসাথে চাপ দিলে connection কম পড়বে। Pool বাড়ানো বা batch লেখা দরকার; hosting-এর connection সীমা জানা দরকার।
8. **Phone normalization:** নিয়ম একাধিক জায়গায় আলাদা। নতুন `phone.js` helper তৈরি করা উচিত; বিদ্যমান কোড পরে ধীরে ধীরে সেখানে যাবে (এখনই না — ঝুঁকি বাড়াবে)।
9. **ভুল DTMF:** Auto call-এ ভুল চাপে অর্ডার বাতিল হতে পারে। বাতিলের জন্য নিশ্চিতকরণ চাই।
10. **সময়:** DB timezone `+06:00`। Log UTC-তে রাখা ভালো; দেখানোর সময় Asia/Dhaka।
11. **বিদ্যমান ফিচার:** Migration শুধু যোগ করবে, কিছু মুছবে না। Order list, স্ট্যাটাস, courier, SMS আগের মতো থাকবে।
12. **Orders phone খোঁজা:** `RIGHT(REGEXP_REPLACE(...))` index ব্যবহার করে না। `customerPhoneNorm` কলাম যোগ করলে ভালো; তবে Orders টেবিলে বদল — আপনার অনুমতি লাগবে।

---

## ৫. যা আপনার কাছ থেকে জানা দরকার

1. **Asterisk VPS:** কোথায় (প্রদানকারী), OS কী, কতটি একসাথে call লাগবে?
2. **IPTSP ও SIP trunk:** প্রদানকারীর নাম, trunk-এর ধরন, কতটি channel।
3. **`096xx` নম্বর:** আপনার নামে নিবন্ধিত? Outbound caller ID হিসেবে অনুমোদিত?
4. **Click-to-call মডেল:** A (browser softphone, প্রস্তাবিত) নাকি B (আগে মোবাইলে ring)?
5. **Auto call-এর অর্ডার:** সব নতুন website order, নাকি নির্দিষ্ট source/স্ট্যাটাস? কতবার retry? কোন সময়ে (Dhaka)?
6. **Auto call-এর DTMF:** সরাসরি অর্ডার বদলাবে, নাকি বাতিলের জন্য আরেকটি নিশ্চিতকরণ?
7. **স্ট্যাটাসের নাম:** "Call Receive kore Nah", "Waiting For Product", "Hand Delivery", "Pending Return", "Courier Pickup / Sales", "Others" — এগুলো `OrderStatus` টেবিলে আছে কি? Key কী হবে? (আমি DB-তে যেতে পারিনি; আপনি admin-এর Order Status পাতা থেকে নিশ্চিত করতে পারেন।)
8. **Recording:** রাখবেন? কতদিন? কাস্টমারকে জানানো হবে?
9. **Bangla voice prompt:** কে রেকর্ড করবে, নাকি TTS?
10. **AI analysis:** Speech-to-text provider (বাংলা সমর্থন), বাজেট।
11. **Admin host:** `dist/` কোথায় serve হয়? WebRTC-র জন্য HTTPS domain কী?
12. **Agent:** কারা (`cs` role?), কতজন, একসাথে কতটি কল?
13. **নতুন npm package:** `ari-client` ও `jssip` যোগ করতে আপত্তি নেই?
14. **`Orders.customerPhoneNorm` কলাম:** migration ও backfill করতে আপত্তি নেই?
15. **DB connection:** Hostinger plan-এ connection সীমা কত? Pool বাড়ানো যাবে?

---

## ৬. পরবর্তী ধাপ

উপরের প্রশ্নের উত্তর পেলে ধাপ ০ (Telephony সেটআপ — কোড ছাড়া) দিয়ে শুরু। তারপর ধাপ ১: migration ও click-to-call। প্রতিটি ধাপ শেষে বদলানো ফাইলের তালিকা ও টেস্টের ফলাফল এই ফাইলে যুক্ত করা হবে।
