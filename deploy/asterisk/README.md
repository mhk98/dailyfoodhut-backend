# Asterisk config (sample)

These are sample configs for the call center's Asterisk server. Copy them to `/etc/asterisk/`, replace every `CHANGE_ME`, and follow the setup steps in the backend's top-level `README.md` ("Call center (Asterisk ARI)").

Files:
- `pjsip.conf` — trunk, WebRTC/SIP transports, agent extensions
- `extensions.conf` — incoming calls go to the Stasis app `callcenter`
- `ari.conf` — the ARI user the backend logs in as
- `http.conf` — ARI port (keep it private) and the WSS endpoint
- `rtp.conf` — media ports and ICE

Never commit real passwords or certificates here.
