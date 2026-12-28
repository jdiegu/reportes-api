import SiteSettings from "../models/SiteSettings.js";

const APP_TIMEZONE = process.env.APP_TIMEZONE || "America/Mexico_City";

function getZonedDayIndex(date = new Date(), timeZone = APP_TIMEZONE) {
  // Returns 0 (Sunday) .. 6 (Saturday) in the configured timezone.
  try {
    const short = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    if (Object.prototype.hasOwnProperty.call(map, short)) return map[short];
  } catch {
    // Fallback to server local time if timezone is invalid.
  }
  return date.getDay();
}

function isManualCloseActive(settings) {
  return settings?.siteClosed === true && settings?.closureMode === "manual";
}

function isScheduledRangeActive(settings, now = new Date()) {
  if (settings?.siteClosed !== true || settings?.closureMode !== "scheduled") return false;
  const nowMs = now.getTime();
  const closeAt = settings.scheduledCloseAt ? new Date(settings.scheduledCloseAt).getTime() : 0;
  const openAt = settings.scheduledOpenAt ? new Date(settings.scheduledOpenAt).getTime() : Infinity;
  return nowMs >= closeAt && nowMs < openAt;
}

function isWeeklyScheduleActive(settings, now = new Date()) {
  const days = Array.isArray(settings?.recurringDays) ? settings.recurringDays : [];
  if (days.length === 0) return false;

  const enabled = settings?.weeklyScheduleEnabled === true;
  // Backward compat: legacy configs used siteClosed + closureMode==='recurring'.
  const legacyRecurring = settings?.siteClosed === true && settings?.closureMode === "recurring";
  if (!enabled && !legacyRecurring) return false;

  const day = getZonedDayIndex(now);
  return days.includes(day);
}

export function getReportsReceptionState(settings, role, now = new Date()) {
  const manual = isManualCloseActive(settings);
  const scheduledRange = isScheduledRangeActive(settings, now);
  const weekly = isWeeklyScheduleActive(settings, now);
  const closed = manual || scheduledRange || weekly;

  const allowedRoles = Array.isArray(settings?.allowedRoles) && settings.allowedRoles.length
    ? settings.allowedRoles
    : ["admin", "boss"];
  const roleExempt = role ? allowedRoles.includes(role) : false;

  const reasons = [];
  if (manual) reasons.push("manual");
  if (scheduledRange) reasons.push("scheduled_range");
  if (weekly) reasons.push("weekly");

  const programmed = scheduledRange || weekly;
  let closureSource = "none";
  if (manual && programmed) closureSource = "both";
  else if (manual) closureSource = "manual";
  else if (programmed) closureSource = "programmed";

  return {
    closed,
    closedForRole: closed && !roleExempt,
    reasons,
    closureSource,
    manual,
    scheduledRange,
    weekly,
    allowedRoles,
    weeklyScheduleEnabled: settings?.weeklyScheduleEnabled === true || (settings?.siteClosed === true && settings?.closureMode === "recurring"),
    recurringDays: Array.isArray(settings?.recurringDays) ? settings.recurringDays : [],
    closureReason: settings?.closureReason || "",
    closureMode: settings?.closureMode || "manual",
    scheduledOpenAt: settings?.scheduledOpenAt || null,
    scheduledCloseAt: settings?.scheduledCloseAt || null,
    siteClosed: settings?.siteClosed === true,
    timezone: APP_TIMEZONE,
  };
}

export function isReportsReceptionClosedForRole(settings, role, now = new Date()) {
  return getReportsReceptionState(settings, role, now).closedForRole;
}

export const getSiteSettings = async (req, res) => {
  try {
    const settings = await SiteSettings.getInstance();
    const state = getReportsReceptionState(settings, req.user?.role);
    res.json({ ...settings.toObject(), reportsReception: state });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getSiteStatus = async (req, res) => {
  try {
    const s = await SiteSettings.getInstance();
    const state = getReportsReceptionState(s, req.user?.role);
    res.json({
      restrictAccess: s.restrictAccess,
      allowedRoles: s.allowedRoles,
      siteClosed: s.siteClosed,
      closureReason: s.closureReason,
      closureMode: s.closureMode,
      scheduledCloseAt: s.scheduledCloseAt,
      scheduledOpenAt: s.scheduledOpenAt,
      recurringDays: s.recurringDays,
      weeklyScheduleEnabled: s.weeklyScheduleEnabled === true,
      reportsReception: state,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateSiteSettings = async (req, res) => {
  try {
    const {
      restrictAccess,
      allowedRoles,
      siteClosed,
      closureReason,
      closureMode,
      scheduledCloseAt,
      scheduledOpenAt,
      recurringDays,
      weeklyScheduleEnabled,
    } = req.body;

    const settings = await SiteSettings.getInstance();

    if (restrictAccess !== undefined) settings.restrictAccess = restrictAccess;
    if (allowedRoles !== undefined) settings.allowedRoles = allowedRoles;
    if (siteClosed !== undefined) settings.siteClosed = siteClosed;
    if (closureReason !== undefined) settings.closureReason = closureReason;
    if (closureMode !== undefined) settings.closureMode = closureMode;
    if (scheduledCloseAt !== undefined) settings.scheduledCloseAt = scheduledCloseAt;
    if (scheduledOpenAt !== undefined) settings.scheduledOpenAt = scheduledOpenAt;
    if (recurringDays !== undefined) settings.recurringDays = recurringDays;
    if (weeklyScheduleEnabled !== undefined) settings.weeklyScheduleEnabled = weeklyScheduleEnabled;

    await settings.save();
    const state = getReportsReceptionState(settings, req.user?.role);
    res.json({ ...settings.toObject(), reportsReception: state });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
