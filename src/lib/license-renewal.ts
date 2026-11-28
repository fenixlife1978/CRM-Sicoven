export type LicenseBillingCycle = "once" | "monthly" | "semiannual" | "yearly";
export type RenewalDecision = {
  cycle: LicenseBillingCycle; previousExpiresAt: string; approvedAt: string; graceUntil: string;
  periodStart: string; newExpiresAt: string; late: boolean;
};
export const LICENSE_RENEWAL_GRACE_MS = 48 * 60 * 60 * 1000;
function addCalendarMonthsUtc(input: Date, months: number): Date {
  const date = new Date(input); const day = date.getUTCDate(); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay)); return date;
}
export function calculateLicenseRenewal(input: { cycle: LicenseBillingCycle; expiresAt: string | Date; approvedAt: string | Date; graceMs?: number }): RenewalDecision {
  const expiry = input.expiresAt instanceof Date ? new Date(input.expiresAt) : new Date(input.expiresAt);
  const approved = input.approvedAt instanceof Date ? new Date(input.approvedAt) : new Date(input.approvedAt);
  if (!Number.isFinite(expiry.getTime()) || !Number.isFinite(approved.getTime())) throw new Error("Fechas de renovación inválidas.");
  if (input.cycle === "once") throw new Error("Las licencias de pago único no pueden renovarse por ciclo.");
  const graceUntil = new Date(expiry.getTime() + (input.graceMs ?? LICENSE_RENEWAL_GRACE_MS));
  const late = approved.getTime() > graceUntil.getTime();
  const periodStart = late ? approved : expiry;
  const months = input.cycle === "monthly" ? 1 : input.cycle === "semiannual" ? 6 : 12;
  const newExpiresAt = addCalendarMonthsUtc(periodStart, months);
  return { cycle: input.cycle, previousExpiresAt: expiry.toISOString(), approvedAt: approved.toISOString(), graceUntil: graceUntil.toISOString(), periodStart: periodStart.toISOString(), newExpiresAt: newExpiresAt.toISOString(), late };
}
