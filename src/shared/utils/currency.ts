/**
 * Convert rupees to integer paise to prevent floating-point drift.
 */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/**
 * Convert integer paise to rupees.
 */
export function paiseToRupees(paise: number): number {
  return paise / 100;
}

/**
 * Format integer paise using Indian numbering system (e.g., ₹12,45,500).
 * Omits .00 when exact whole rupees.
 */
export function formatINRFromPaise(paise: number): string {
  const rupees = paise / 100;
  const hasDecimals = paise % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(rupees);
}

/**
 * Format rupees using Indian numbering system (e.g., ₹1,000).
 */
export function formatINR(rupees: number): string {
  const hasDecimals = Math.round(rupees * 100) % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(rupees);
}

/**
 * Format an event serial number as zero-padded 6-digit string (e.g., #000125) or 3+ digits.
 */
export function formatSerialNumber(serialNumber: number, width = 6): string {
  return `#${String(serialNumber).padStart(width, '0')}`;
}
