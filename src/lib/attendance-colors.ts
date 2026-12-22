// Attendance colour configuration shared by Settings and the PDF attendance side table.
// Validates hex colours and converts them to RGB tuples for jsPDF styling.

// Four configurable colours: text and box background for present and absent workers.
export interface AttendanceColors {
  presentText: string;
  presentBox: string;
  absentText: string;
  absentBox: string;
}

// Fallback palette used when saved settings are missing or contain invalid colours.
export const DEFAULT_ATTENDANCE_COLORS: AttendanceColors = {
  presentText: "#15803d",
  presentBox: "#ffffff",
  absentText: "#b91c1c",
  absentBox: "#ffffff",
};

// Type guard for six-digit CSS hex colours.
const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);

// Coerces stored settings into a complete colour set, replacing any invalid or missing field with its default.
// Inputs: unknown parsed JSON value. Returns a fully populated AttendanceColors object.
export function normalizeAttendanceColors(value: unknown): AttendanceColors {
  const candidate = value && typeof value === "object" ? value as Partial<AttendanceColors> : {};
  return {
    presentText: isHexColor(candidate.presentText) ? candidate.presentText : DEFAULT_ATTENDANCE_COLORS.presentText,
    presentBox: isHexColor(candidate.presentBox) ? candidate.presentBox : DEFAULT_ATTENDANCE_COLORS.presentBox,
    absentText: isHexColor(candidate.absentText) ? candidate.absentText : DEFAULT_ATTENDANCE_COLORS.absentText,
    absentBox: isHexColor(candidate.absentBox) ? candidate.absentBox : DEFAULT_ATTENDANCE_COLORS.absentBox,
  };
}

// Converts a hex colour string into an [r, g, b] tuple; invalid input falls back via normalizeAttendanceColors.
export function hexToRgb(value: string): [number, number, number] {
  const color = normalizeAttendanceColors({ presentText: value }).presentText;
  return [
    Number.parseInt(color.slice(1, 3), 16),
    Number.parseInt(color.slice(3, 5), 16),
    Number.parseInt(color.slice(5, 7), 16),
  ];
}
