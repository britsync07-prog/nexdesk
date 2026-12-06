export interface AttendanceColors {
  presentText: string;
  presentBox: string;
  absentText: string;
  absentBox: string;
}

export const DEFAULT_ATTENDANCE_COLORS: AttendanceColors = {
  presentText: "#15803d",
  presentBox: "#ffffff",
  absentText: "#b91c1c",
  absentBox: "#ffffff",
};

const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);

export function normalizeAttendanceColors(value: unknown): AttendanceColors {
  const candidate = value && typeof value === "object" ? value as Partial<AttendanceColors> : {};
  return {
    presentText: isHexColor(candidate.presentText) ? candidate.presentText : DEFAULT_ATTENDANCE_COLORS.presentText,
    presentBox: isHexColor(candidate.presentBox) ? candidate.presentBox : DEFAULT_ATTENDANCE_COLORS.presentBox,
    absentText: isHexColor(candidate.absentText) ? candidate.absentText : DEFAULT_ATTENDANCE_COLORS.absentText,
    absentBox: isHexColor(candidate.absentBox) ? candidate.absentBox : DEFAULT_ATTENDANCE_COLORS.absentBox,
  };
}

export function hexToRgb(value: string): [number, number, number] {
  const color = normalizeAttendanceColors({ presentText: value }).presentText;
  return [
    Number.parseInt(color.slice(1, 3), 16),
    Number.parseInt(color.slice(3, 5), 16),
    Number.parseInt(color.slice(5, 7), 16),
  ];
}
