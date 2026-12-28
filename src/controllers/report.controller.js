import Report from "../models/Report.js";
import User from "../models/User.js";
import AuditLog from "../models/AuditLog.js";
import BalanceMovement from "../models/BalanceMovement.js";
import SiteSettings from "../models/SiteSettings.js";
import { createNotification } from "./notification.controller.js";
import { isReportsReceptionClosedForRole } from "./siteSettings.controller.js";
import fs from "fs";
import path from "path";

function unlinkFile(filePath) {
  const fullPath = path.resolve(filePath);
  return new Promise((resolve) => {
    fs.unlink(fullPath, (err) => {
      if (err && err.code !== "ENOENT") {
        console.warn(`[FILES] No se pudo eliminar: ${filePath}`);
      }
      resolve();
    });
  });
}

async function notifyAdmins(title, message, type = "info", reportId = null) {
  try {
    const admins = await User.find({ role: { $in: ["admin", "boss"] }, active: { $ne: false } }).select("_id");
    for (const admin of admins) {
      await createNotification(admin._id, title, message, type, reportId);
    }
  } catch (e) {
    console.warn("[NOTIFICATION] Error notificando admins:", e.message);
  }
}

export const createReport = async (req, res) => {
  try {
    const siteSettings = await SiteSettings.getInstance();
    if (isReportsReceptionClosedForRole(siteSettings, req.user?.role)) {
      return res.status(403).json({
        message: "La recepcion de nuevos reportes esta cerrada temporalmente. Puedes seguir consultando tus reportes existentes.",
        code: "REPORTS_RECEPTION_CLOSED",
        closureReason: siteSettings.closureReason || "",
        closureMode: siteSettings.closureMode || "manual",
        scheduledOpenAt: siteSettings.scheduledOpenAt || null,
        recurringDays: siteSettings.recurringDays || [],
      });
    }

    const { user, mail, password, platform, platform_type, delivery_date, description, account_duration, is_batch, batch_emails } =
      req.body;

    const batch = is_batch === "true" || is_batch === true;
    const parsedEmails = batch
      ? (batch_emails ? (typeof batch_emails === "string" ? JSON.parse(batch_emails) : batch_emails) : [])
      : [];

    const report = await Report.create({
      user: user,
      mail,
      password,
      platform,
      platform_type: platform_type || "account",
      delivery_date,
      description,
      account_duration: account_duration ? Number(account_duration) : 1,
      is_batch: batch,
      batch_emails: parsedEmails,
      fail_evidence: req.files.fail_evidence[0].path,
      delivery_evidence: req.files.delivery_evidence[0].path,
      updatedBy: req.user?.id || null,
    });

    await AuditLog.create({
      user: req.user?.id || user,
      action: "CREATE",
      report: report._id,
    });

    const reporterName = req.user?.username || "Un usuario";
    const emailCount = batch ? parsedEmails.length : 1;
    const suffix = batch && emailCount > 1 ? ` (${emailCount} cuentas en lote)` : "";
    await notifyAdmins(
      "Nuevo reporte",
      `${reporterName} reporto ${platform}${suffix}.`,
      "info",
      report._id,
    );

    res.status(201).json(report);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getReports = async (req, res) => {
  try {
    let reports;
    if (req.user.role === "admin" || req.user.role === "boss") {
      reports = await Report.find().populate("user").populate("updatedBy").populate("resolution.resolvedBy");
    } else {
      reports = await Report.find({ user: req.user.id }).populate("user").populate("updatedBy").populate("resolution.resolvedBy");
    }

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getReportById = async (req, res) => {
  try {
    const report = await Report.findById(req.params.id)
      .populate("user")
      .populate("updatedBy")
      .populate("resolution.resolvedBy");

    if (!report) return res.status(404).json({ message: "No encontrado" });

    res.json(report);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const resolveReport = async (req, res) => {
  try {
    const { text, type, replaced_mail, replaced_password, replaced_mails, credit_amount } = req.body;

    const report = await Report.findById(req.params.id);
    if (!report) return res.status(404).json({ message: "No encontrado" });

    const resolutionData = {
      text,
      type,
      replaced_mail: replaced_mail || "",
      replaced_password: replaced_password || "",
      replaced_mails: replaced_mails || [],
      credit_amount: credit_amount || 0,
      resolvedBy: req.user?.id || null,
      resolvedAt: new Date(),
    };

    const scope = type === "replace" ? { account_key: report.account_key } : { _id: report._id };
    await Report.updateMany(
      scope,
      {
        $set: {
          status: "resolved",
          resolution: resolutionData,
          updatedBy: req.user?.id || null,
        },
      },
    );

    if (type === "credit" && credit_amount > 0) {
      const owner = await User.findById(report.user);
      if (owner) {
        const previousBalance = owner.balance;
        owner.balance = owner.balance + credit_amount;
        await owner.save();

        await BalanceMovement.create({
          user: owner._id,
          admin: req.user?.id || null,
          previousBalance,
          amount: credit_amount,
          newBalance: owner.balance,
          type: "credit",
          description: "Credito por resolucion de reporte",
        });
      }
    }

    await AuditLog.create({
      user: req.user?.id,
      action: "RESOLVE",
      report: report._id,
      details: { text, type, credit_amount, replaced_mail },
    });

    const typeLabel = type === "replace" ? "reemplazo de credenciales" : type === "credit" ? `saldo de $${credit_amount}` : type === "reactivated" ? "reactivación de cuenta" : "rechazo";
    await createNotification(
      report.user,
      "Reporte resuelto",
      `Tu reporte de ${report.platform} fue resuelto con ${typeLabel}.`,
      "success",
      report._id,
    );

    res.json({ message: "Reportes resueltos en cadena" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateReport = async (req, res) => {
  try {
    const report = await Report.findById(req.params.id);
    if (!report) return res.status(404).json({ message: "No encontrado" });

    const isAdmin = req.user.role === "admin" || req.user.role === "boss";
    const isOwner = String(report.user) === req.user.id;
    const isPending = report.status === "pending";

    if (!isAdmin && !(isOwner && isPending)) {
      return res.status(403).json({ message: "No tienes permiso para editar este reporte" });
    }

    const allowedFields = ["mail", "password", "platform", "platform_type", "delivery_date", "description", "account_duration", "is_batch", "batch_emails"];
    const update = { updatedBy: req.user.id };

    if (isAdmin && req.body.status) update.status = req.body.status;

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        update[field] = req.body[field];
      }
    }

    let resolutionDelta = 0;
    if (isAdmin && req.body.resolution) {
      const oldRes = report.resolution || {};
      const oldCredit = oldRes.type === "credit" ? Number(oldRes.credit_amount) || 0 : 0;
      const newCredit = req.body.resolution.type === "credit" ? Number(req.body.resolution.credit_amount) || 0 : 0;
      resolutionDelta = newCredit - oldCredit;
      update.resolution = {
        ...req.body.resolution,
        resolvedBy: req.body.resolution.resolvedBy || oldRes.resolvedBy || req.user.id,
        resolvedAt: req.body.resolution.resolvedAt || oldRes.resolvedAt || new Date(),
      };
      update.status = "resolved";
    }

    const updated = await Report.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after' })
      .populate("user")
      .populate("updatedBy")
      .populate("resolution.resolvedBy");

    if (isAdmin && req.body.resolution) {
      if (update.resolution.type === "replace") {
        await Report.updateMany(
          { _id: { $ne: req.params.id }, account_key: report.account_key },
          { $set: { resolution: update.resolution, status: "resolved", updatedBy: req.user.id } },
        );
      }

      if (resolutionDelta !== 0) {
        const owner = await User.findById(report.user);
        if (owner) {
          const previousBalance = owner.balance;
          owner.balance = Math.max(0, owner.balance + resolutionDelta);
          await owner.save();

          await BalanceMovement.create({
            user: owner._id,
            admin: req.user?.id || null,
            previousBalance,
            amount: resolutionDelta,
            newBalance: owner.balance,
            type: "adjustment",
            description: "Ajuste por edicion de resolucion de reporte",
          });
        }
      }
    }

    await AuditLog.create({
      user: req.user.id,
      action: req.body.status ? `STATUS_${req.body.status.toUpperCase()}` : "UPDATE",
      report: updated._id,
      details: req.body,
    });

    if (req.body.status && req.body.status !== report.status) {
      const statusLabel = req.body.status === "in_progress" ? "en proceso" : req.body.status === "resolved" ? "resuelto" : req.body.status;
      await createNotification(
        report.user,
        "Actualizacion de reporte",
        `Tu reporte de ${report.platform} ha sido puesto ${statusLabel}.`,
        req.body.status === "resolved" ? "success" : "info",
        report._id,
      );
    }

    if (isAdmin && !req.body.status) {
      await notifyAdmins(
        "Reporte actualizado",
        `${req.user.username} actualizo el reporte de ${report.platform}.`,
        "info",
        report._id,
      );
    }

    res.json(updated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const STATS_TIMEZONE = process.env.APP_TIMEZONE || "America/Mexico_City";

function getZonedDateParts(date = new Date(), timeZone = STATS_TIMEZONE) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

function zonedDateTimeToUtc({ year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0 }, timeZone = STATS_TIMEZONE) {
  // Convert a wall-clock time in `timeZone` to a UTC Date.
  const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  const asTz = new Date(utcGuess.toLocaleString("en-US", { timeZone }));
  const diff = utcGuess.getTime() - asTz.getTime();
  return new Date(utcGuess.getTime() + diff);
}

function parseYmd(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return { year, month, day };
}

function ymdString({ year, month, day }) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addUtcDays(ymd, days) {
  const dt = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + days));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function resolveStatsRange(query = {}) {
  const nowParts = getZonedDateParts(new Date(), STATS_TIMEZONE);
  const hasFrom = query.from !== undefined && query.from !== "";
  const hasTo = query.to !== undefined && query.to !== "";
  if (hasFrom !== hasTo) {
    return { error: "Debes enviar fecha inicial y fecha final." };
  }

  let from = hasFrom ? parseYmd(query.from) : { year: nowParts.year, month: nowParts.month, day: 1 };
  let to = hasTo ? parseYmd(query.to) : { year: nowParts.year, month: nowParts.month, day: daysInMonth(nowParts.year, nowParts.month) };

  if (!from || !to) {
    return { error: "Formato de fecha invalido. Usa YYYY-MM-DD." };
  }

  const fromKey = ymdString(from);
  const toKey = ymdString(to);
  if (fromKey > toKey) {
    return { error: "La fecha inicial no puede ser posterior a la fecha final." };
  }

  const start = zonedDateTimeToUtc({ ...from, hour: 0, minute: 0, second: 0, millisecond: 0 }, STATS_TIMEZONE);
  const endExclusive = zonedDateTimeToUtc({ ...addUtcDays(to, 1), hour: 0, minute: 0, second: 0, millisecond: 0 }, STATS_TIMEZONE);

  return { from: fromKey, to: toKey, start, endExclusive, timezone: STATS_TIMEZONE };
}

export const getStats = async (req, res) => {
  try {
    const range = resolveStatsRange(req.query);
    if (range.error) return res.status(400).json({ message: range.error });

    const createdMatch = { createdAt: { $gte: range.start, $lt: range.endExclusive } };
    const resolvedMatch = {
      status: "resolved",
      "resolution.resolvedAt": { $gte: range.start, $lt: range.endExclusive },
    };
    const creditResolvedMatch = {
      "resolution.type": "credit",
      "resolution.resolvedAt": { $gte: range.start, $lt: range.endExclusive },
    };
    const dateExpr = (field) => ({ $dateToString: { format: "%Y-%m-%d", date: field, timezone: STATS_TIMEZONE } });
    const hourExpr = (field) => ({ $hour: { date: field, timezone: STATS_TIMEZONE } });

    const [
      totalReports,
      statusCounts,
      platforms,
      reportsByDay,
      creditsByDay,
      creditsTotal,
      topUsers,
      statusByDay,
      platformStatus,
      avgResolutionMs,
      reportsByHour,
      avgResolutionByDay,
    ] = await Promise.all([
      Report.countDocuments(createdMatch),
      Report.aggregate([
        { $match: createdMatch },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Report.aggregate([
        { $match: createdMatch },
        { $group: { _id: "$platform", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Report.aggregate([
        { $match: createdMatch },
        {
          $group: {
            _id: dateExpr("$createdAt"),
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Report.aggregate([
        { $match: creditResolvedMatch },
        { $sort: { "resolution.resolvedAt": 1 } },
        {
          $group: {
            _id: "$account_key",
            date: { $first: dateExpr("$resolution.resolvedAt") },
            amount: { $first: { $ifNull: ["$resolution.credit_amount", 0] } },
          },
        },
        { $group: { _id: "$date", amount: { $sum: "$amount" } } },
        { $sort: { _id: 1 } },
      ]),
      Report.aggregate([
        { $match: creditResolvedMatch },
        {
          $group: {
            _id: "$account_key",
            amount: { $first: { $ifNull: ["$resolution.credit_amount", 0] } },
          },
        },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
      // Top cuentas por saldo: estado actual (no dependiente de periodo de reportes)
      User.find({ role: "user", active: true })
        .sort({ balance: -1 })
        .limit(8)
        .select("username name balance avatarSeed"),
      Report.aggregate([
        { $match: createdMatch },
        {
          $group: {
            _id: {
              date: dateExpr("$createdAt"),
              status: "$status",
            },
            count: { $sum: 1 },
          },
        },
        { $project: { _id: 0, date: "$_id.date", status: "$_id.status", count: 1 } },
        { $sort: { date: 1 } },
      ]),
      Report.aggregate([
        { $match: createdMatch },
        {
          $group: {
            _id: { platform: "$platform", status: "$status" },
            count: { $sum: 1 },
          },
        },
        { $project: { _id: 0, platform: "$_id.platform", status: "$_id.status", count: 1 } },
        { $sort: { platform: 1 } },
      ]),
      Report.aggregate([
        { $match: resolvedMatch },
        {
          $group: {
            _id: null,
            avgMs: { $avg: { $subtract: ["$resolution.resolvedAt", "$createdAt"] } },
          },
        },
      ]),
      Report.aggregate([
        { $match: createdMatch },
        { $group: { _id: hourExpr("$createdAt"), count: { $sum: 1 } } },
        { $project: { _id: 0, hour: "$_id", count: 1 } },
        { $sort: { hour: 1 } },
      ]),
      Report.aggregate([
        { $match: resolvedMatch },
        {
          $group: {
            _id: dateExpr("$resolution.resolvedAt"),
            avgMs: { $avg: { $subtract: ["$resolution.resolvedAt", "$createdAt"] } },
          },
        },
        { $project: { _id: 0, date: "$_id", avgMs: 1 } },
        { $sort: { date: 1 } },
      ]),
    ]);

    const findCount = (status) =>
      (statusCounts.find((s) => s._id === status) || {}).count || 0;

    const resolvedCount = findCount("resolved");
    const round = (n, p = 10) => Math.round(n * p) / p;

    res.json({
      range: { from: range.from, to: range.to, timezone: range.timezone },
      totals: {
        reports: totalReports,
        pending: findCount("pending"),
        in_progress: findCount("in_progress"),
        resolved: resolvedCount,
        credits_awarded: creditsTotal[0]?.total || 0,
      },
      platforms: platforms.map((p) => ({ platform: p._id, count: p.count })),
      statuses: statusCounts.map((s) => ({ status: s._id, count: s.count })),
      reportsByDay: reportsByDay.map((d) => ({ date: d._id, count: d.count })),
      creditsByDay: creditsByDay.map((d) => ({ date: d._id, amount: d.amount })),
      statusByDay,
      platformStatus,
      reportsByHour,
      avgResolutionByDay,
      metrics: {
        success_rate: totalReports ? round((resolvedCount / totalReports) * 100) : 0,
        avg_resolution_hours: avgResolutionMs[0]?.avgMs
          ? round(avgResolutionMs[0].avgMs / 3600000)
          : 0,
        resolved_count: resolvedCount,
        total_reports: totalReports,
      },
      topUsers,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deleteReport = async (req, res) => {
  try {
    const report = await Report.findById(req.params.id);

    if (!report) return res.status(404).json({ message: "No encontrado" });

    await Promise.all([
      unlinkFile(report.fail_evidence),
      unlinkFile(report.delivery_evidence),
    ]);

    await report.deleteOne();

    await AuditLog.create({
      user: req.user.id,
      action: "DELETE",
      report: report._id,
    });

    res.json({ message: "Reporte eliminado" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
