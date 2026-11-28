import test from "node:test";
import assert from "node:assert/strict";
import { calculateLicenseRenewal, LICENSE_RENEWAL_GRACE_MS } from "../src/lib/license-renewal";
const expiry = "2026-12-10T23:59:59.999Z";
test("monthly renewal during grace preserves the previous cycle", () => { const r=calculateLicenseRenewal({cycle:"monthly",expiresAt:expiry,approvedAt:"2026-12-12T23:59:59.999Z"}); assert.equal(r.late,false); assert.equal(r.periodStart,expiry); assert.equal(r.newExpiresAt,"2027-01-10T23:59:59.999Z"); });
test("late payment starts a new monthly cycle", () => { const r=calculateLicenseRenewal({cycle:"monthly",expiresAt:expiry,approvedAt:"2026-12-13T00:00:00.000Z"}); assert.equal(r.late,true); assert.equal(r.periodStart,"2026-12-13T00:00:00.000Z"); assert.equal(r.newExpiresAt,"2027-01-13T00:00:00.000Z"); });
test("calculates semiannual and annual cycles", () => { assert.equal(calculateLicenseRenewal({cycle:"semiannual",expiresAt:expiry,approvedAt:expiry}).newExpiresAt,"2027-06-10T23:59:59.999Z"); assert.equal(calculateLicenseRenewal({cycle:"yearly",expiresAt:expiry,approvedAt:expiry}).newExpiresAt,"2027-12-10T23:59:59.999Z"); });
test("clamps month-end", () => { assert.equal(calculateLicenseRenewal({cycle:"monthly",expiresAt:"2026-01-31T12:00:00.000Z",approvedAt:"2026-01-31T12:00:00.000Z"}).newExpiresAt,"2026-02-28T12:00:00.000Z"); });
test("grace is exactly 48 hours", () => { assert.equal(LICENSE_RENEWAL_GRACE_MS,48*60*60*1000); });

test("one-time license cycles cannot be renewed", () => { assert.throws(() => calculateLicenseRenewal({cycle:"once",expiresAt:expiry,approvedAt:expiry}), /pago único/); });
