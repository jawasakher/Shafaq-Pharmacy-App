# Unified isolated Release Candidate acceptance

## Candidate boundary
This branch starts at PR #11 head b69e61323823abd037eb302fc3c26099fbffdcb6. That history contains PR #2–6 and #8–11. PR #7 base is 88e39e9e8b11fcf62c6789b1597d524aa3dae138; its latest head 6526487ce89269a1808525f7f4f0d6c8e97cb287 changes exactly one file, `.github/workflows/android-device-acceptance.yml`, across two commits. Only that test-only workflow is incorporated/adapted. No older application sources or release workflow changes are integrated.

This is an **isolated test candidate, not production**. No GitHub release/tag, deployment, production database, real prescription/patient data, OTP delivery, notifications or external payment. Official provider/financial rules, authoritative drug and professional records, production privacy/recovery/retention/monitoring and owner approval remain unresolved. Test-only catalog, licensing and financial guard boundaries stay intact.

## Native APK CI
The acceptance job can run only for the same-repository `test/shafaq-unified-rc` PR targeting `fix/shafaq-professional-verification`. It checks out the exact PR head (not an unrelated merge tree), uses the non-production app ID `com.shafaq.mobile.acceptance.rc`, scheme `shafaq-rc-test`, loopback-only test API `http://127.0.0.1:18300/api/v1`, no OTA updates, no backup, and debug test signing (not a production certificate). ARM64 release-style embedded JS uses the test environment, not Metro. The workflow verifies actual APK package, signature against the known public test debug certificate, manifest, network policy, architecture, embedded test API and SHA-256, and uploads only the verified artifact and evidence for three days. This is a GitHub Actions artifact, not a release.

### Physical Android acceptance checklist
1. Obtain ZIP directly from the exact successful workflow run (or authorized provided file); inspect SOURCE-COMMIT.txt against the accepted RC head. Extract to a new folder and verify SHA256SUMS.txt before installing. On Windows use `Get-FileHash -Algorithm SHA256 .\Shafaq-RC-Test-arm64.apk` and compare the full digest. Use current Android SDK apksigner to verify cert/digest; do not install if any mismatch.
2. Connect a dedicated authorized Android ARM64 test phone via USB, unlock it and allow USB debugging. `adb devices` must show intended serial as device. Do not install on a production/clinical device or remove extant app data. Dedicated app package is separate from the production and prior acceptance APK.
3. Start the exact candidate API via NODE_ENV=test with a fresh PostgreSQL loopback database proven by TEST_DATABASE_URL identity and marker. Use mock OTP transport and local private test storage. Do not enable external OTP/notification, real payment or real credentials. API should bind only loopback port 18300. Check `http://127.0.0.1:18300/health` from the laptop and verify test startup/preflight logs (health alone is not isolation proof).
4. `adb -s SERIAL reverse tcp:18300 tcp:18300` and `adb -s SERIAL reverse --list` to verify forwarding. Install only after previous checks: `adb -s SERIAL install Shafaq-RC-Test-arm64.apk`. Confirm Success and `adb -s SERIAL shell pm path com.shafaq.mobile.acceptance.rc`; launch `adb -s SERIAL shell am start -n com.shafaq.mobile.acceptance.rc/com.shafaq.mobile.MainActivity`. Reject update/install/signature conflicts rather than uninstall unrelated apps.
5. Execute test journey for customer signup/login, permission refusal/retry, own address, manual/catalog request, synthetic prescription photo picker/upload and review, quote/customer confirmation, payment unavailable, separately pre-seeded isolated synthetic payment-driven preparation and driver/OTP delivery flow, pharmacist/customer consultation, admin MFA/verification, support/stock, offline/restart/logout; no actual external provider activity. Use only newly generated synthetic images/records, not personal photo gallery. Record actual screen and API outcome for each; distinguish native OS behavior from web JS export. Verify wrong OTP, expired session, non-owner access, old payment and revoked pharmacist gates.
6. Disconnect forwarding and stop isolated API/database after test. Do not delete production data or reset devices. Native acceptance is **pending until performed on physical test device**, even when APK build, signature and hashes pass.

## Evidence checklist
- [ ] exact-head GitHub server and mobile CI
- [ ] 30 fresh forward migrations, old synthetic upgrade, no fabricated clinical/catalog/licensing data
- [ ] HTTP E2E and unit regression, mobile transport/unit, TypeScript/build/lint/Expo exports
- [ ] isolated browser user journeys and negative gates
- [ ] paired private storage/database recovery evidence
- [ ] dedicated APK verified identity, signature and digest
- [ ] actual physical Android behavior on dedicated device
- [ ] authoritative external provider, regulatory/licensure and privacy/retention/backup/incident policy evidence
- [ ] owner explicit production release approval after all gates

Never report a checked gate before evidence; details are appended in PR discussion as acceptance proceeds. No deployment or production release is authorized by this document.
