# P1 browser smoke test — E-NET-001 / C1
The automated test opens two actual Chromium tabs in one headless browser process on one host, serves only the lab's static files over loopback, generates two independent ephemeral identities, exchanges signed signaling, checks both authenticated channel states, measures one synthetic ping RTT, and verifies rejection of a tampered offer. No external STUN, TURN or signaling service, package downloads, accounts or private prompts are involved. Automation conveys fingerprints directly in a controlled test harness; actual users must independently verify fingerprints.

Run on a machine with Node 22+ and Chrome/Chromium:
```sh
node tests/browser/webrtc-smoke.mjs
# or CHROME_BIN=/path/to/chromium node tests/browser/webrtc-smoke.mjs
```
The script uses built-in WebSocket and Chrome DevTools Protocol; it starts a temporary loopback HTTP server and temporary browser profile, then cleans up. Chrome is run without its OS sandbox in this isolated CI experiment only; do not use that flag to browse untrusted websites or for production. Test inputs are synthetic, static and local. Output includes browser version, host count, candidate types if exposed, and one RTT observation, not network addresses or SDP.

CI definition: .github/workflows/browser-smoke.yml. Actual outcome must be obtained from the workflow run and recorded separately; this document is not evidence of execution. C1 cannot demonstrate two physical devices, WAN, mobile suspension, full 100-sample benchmark, independent crypto review, or NAT traversal. Those remain separate cases. Do not close NET-001 based on C1.
