// Expiry is a local calendar date, valid through the end of that day.
// Convert civil dates to day numbers so 23/25-hour days do not skew the count.
function dayNumber(value) {
  const date = new Date(value)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
}
export function expiryDays(value, now = Date.now()) {
  return dayNumber(value) - dayNumber(now)
}
