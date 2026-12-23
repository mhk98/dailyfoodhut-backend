## Role Menu Permissions

Backend now supports persistent, role-based menu permissions backed by the `RolePermission` table.

### Flow

- User logs in through `POST /api/v1/user/login`
- Login response now includes `menuPermissions` for the user's role
- `auth()` verifies the JWT and loads effective role permissions
- `requireMenuPermission("menu_key")` protects menu-scoped APIs
- If a role has no DB row yet, the server falls back to seeded default permissions

### Endpoints

- `GET /api/v1/role-permissions`
- `GET /api/v1/role-permissions/:role`
- `PUT /api/v1/role-permissions/:role`

Only `superAdmin` and `admin` can manage role permissions.

### Login Response

```json
{
  "success": true,
  "data": {
    "accessToken": "token_here",
    "user": {
      "Id": 1,
      "Email": "admin@example.com",
      "role": "admin"
    },
    "menuPermissions": ["overview", "inventory", "product"]
  }
}
```

### Notes

- Valid menu keys are defined in `app/enums/menuPermissions.js`
- Default role mappings live in `app/config/roleMenuPermissions.js`
- Protected routes can stack `auth()`, `requireRoles(...)`, and `requireMenuPermission(...)`

### Automatic courier status sync

After the database is ready and the server starts listening, the backend checks
Steadfast and Pathao orders in `in_courier` or `on_hold` immediately and every
five minutes. Existing stuck orders are included. It uses the courier credentials
saved in site settings and the existing provider status mappings. Pathao orders
need a saved consignment ID or tracking code; Steadfast can also look up the invoice.
Provider failures are logged and retried on the next sweep. Large queues can take
longer than five minutes; sweeps do not overlap within a server process.

Deploy/restart the backend to enable the worker. The server must stay running;
this is polling, not an instant webhook or a browser push update.
Run the regression tests with `node --test tests/*.test.js`.

## Call center (Asterisk ARI)

The call center connects the admin panel to an Asterisk server over ARI. It handles click-to-call from the order list, incoming calls to the business number, and call outcomes that update the order status. Sample Asterisk config is in `deploy/asterisk/`.

### What runs where

- **Asterisk** runs on its own VPS (not on the Hostinger Node host). It talks to the IPTSP over a SIP trunk.
- **This backend** connects to Asterisk's ARI (HTTP + WebSocket) and runs the Stasis app named by `ARI_APP_NAME`.
- **Agents** are Users with an extension (Users page > call agent). Their phones register to Asterisk as that extension.
- **Settings** (Website Setting > Call Center): business number, office hours, and the mapping from call result to order status.

### Setup steps

1. **Server and firewall.** Use a VPS with a public IP. Open only:
   - `5060/udp` from the IPTSP's IP (trunk signalling)
   - `8089/tcp` from anywhere (browser WSS, used later by the softphone)
   - `10000-20000/udp` (RTP media) from the IPTSP and agents
   - `8088/tcp` (ARI) **not** public. Reach it over a private network, or through an HTTPS reverse proxy that allows only the backend's IP.
2. **Install Asterisk 20 LTS** (or a newer LTS) with PJSIP and ARI support. Use the distribution's packages only if they are that version or newer.
3. **TLS certificate** for your SIP domain (for example with certbot) for the WSS transport.
4. **Copy the sample configs** from `deploy/asterisk/` to `/etc/asterisk/`:
   `pjsip.conf`, `extensions.conf`, `ari.conf`, `http.conf`, `rtp.conf`.
   Replace every `CHANGE_ME` value. Use a strong, unique password for each agent and for ARI.
5. **Trunk details** from the IPTSP: their host, their IP (for `trunk-identify`), the business number, and the number format they expect (`880…` or `01…`). Update `CALL_CUSTOMER_DIAL_TEMPLATE` to match.
6. **Reload and check** on the Asterisk server:
   ```
   asterisk -rx "core reload"
   asterisk -rx "pjsip show endpoints"
   asterisk -rx "http show status"
   ```
7. **Backend `.env`** (on the Node host; set the same keys in the Hostinger Environment Variables panel):
   ```
   CALL_CENTER_ENABLED=true
   ARI_URL=https://<your ARI reverse proxy or private address>
   ARI_USERNAME=dfh-backend
   ARI_PASSWORD=<the ARI password from ari.conf>
   ARI_APP_NAME=callcenter
   ```
   Restart the backend. The log should show `[callcenter] ARI connected`. If it does not, the log shows the error and the backend retries with backoff. The API keeps running either way.
8. **Panel setup.** Settings > Call Center: enter the business number and office hours, and check the result-to-status mapping. Users page: turn on call agent for each agent and give their extension (must match `pjsip.conf`).
9. **Test an agent phone.** Register a SIP softphone to the extension (server `sip.<your domain>`, user and password from `pjsip.conf`). Then check `asterisk -rx "pjsip show contacts"`; the agent should appear.

### Calling the API

Routes are mounted at `/api/v1/calls`:

| Method | Path | Who | What |
|---|---|---|---|
| POST | `/originate` | superAdmin, admin, cs | `{ "order_id": 42 }` — rings the agent, then the customer |
| POST | `/:id/outcome` | superAdmin, admin, cs | `{ "result": "customer_confirmed", "note": "...", "dueAt": "..." }` — maps to the order status |
| POST | `/:id/notes` | superAdmin, admin, cs | `{ "note": "..." }` |
| GET | `/?orderId=42` | superAdmin, admin, cs | call history for an order |
| GET | `/status` | superAdmin, admin, cs | ARI connection state and active calls |
| GET/PUT | `/settings` | superAdmin, admin | call center settings |
| GET | `/agents` | superAdmin, admin | every user with extension and on/off |
| PUT | `/agents/:userId` | superAdmin, admin | `{ "enabled": true, "extension": "1001" }` |

Socket.IO events sent to the agent's browser: `incoming_call`, `call_answered`, `call_ended`.

### Testing without Asterisk

- **Unit tests** (fake ARI and fake database, no network):
  ```
  node --test tests/call-center.test.js
  ```
- **Scenario runner** (prints every ARI operation and socket event):
  ```
  node tools/callcenter-fake-events.js inbound
  node tools/callcenter-fake-events.js missed
  node tools/callcenter-fake-events.js outbound
  ```
- **Live ARI check without calls:** with ARI reachable, `curl -u dfh-backend:<password> https://<ARI_URL>/ari/asterisk/info` should return the Asterisk version.

### Known limits in this step

- No browser softphone yet. Agents use a SIP softphone app registered to their extension. The JsSIP browser softphone is the next step.
- Auto call (automatic confirmation calls) is not included yet.
- Call state for calls in progress is kept in memory. Restarting the backend drops calls in progress, but history in the `calls` table is kept.
