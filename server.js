"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomInt } = require("node:crypto");
const nodemailer = require("nodemailer");

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 64 * 1024;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const requestsByIp = new Map();

const MENU = {
  "研選純茶|三韻十五茶": [45],
  "研選純茶|桂花輕烏龍": [45],
  "研選純茶|茶花紅烏龍": [45],
  "研選純茶|朱檀普洱紅": [40],
  "研選純茶|米香玉露菁": [40],
  "牧場直達|三韻十五茶": [65, 75],
  "牧場直達|桂花輕烏龍": [65, 75],
  "牧場直達|茶花紅烏龍": [65, 75],
  "牧場直達|琥珀鐵觀音": [65, 75],
  "牧場直達|金杯香紅玉": [60, 70],
  "牧場直達|朱檀普洱紅": [60, 70],
  "牧場直達|米香玉露菁": [60, 70],
  "UG奶茶|三韻十五茶": [65, 75],
  "UG奶茶|桂花輕烏龍": [65, 75],
  "UG奶茶|茶花紅烏龍": [65, 75],
  "UG奶茶|琥珀鐵觀音": [60, 70],
  "UG奶茶|金杯香紅玉": [60, 70],
  "UG奶茶|朱檀普洱紅": [60, 70],
  "UG奶茶|米香玉露菁": [60, 70],
  "果香四溢|青檸桂花蜜": [65, 75],
  "果香四溢|蜜柑紅烏龍": [65, 75],
  "果香四溢|葡萄柚十茶": [75, 80],
  "雲頂奶蓋|桂花輕烏龍": [95],
  "雲頂奶蓋|茶花紅烏龍": [95]
};
const SUGARS = new Set(["全糖", "少糖", "半糖", "微糖", "無糖"]);
const ICES = new Set(["正常冰", "少冰", "微冰", "去冰", "常溫", "熱飲"]);
const EXTRAS = new Set(["紅烏龍拿鐵", "燕麥奶"]);
const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/images.jfif": { file: "images.jfif", type: "image/jpeg" }
};

function json(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(JSON.stringify(payload));
}

function htmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(Object.assign(new Error("Request too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function checkRateLimit(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim()
    || req.socket.remoteAddress
    || "unknown";
  const now = Date.now();
  const recent = (requestsByIp.get(ip) || []).filter((time) => now - time < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) return false;
  recent.push(now);
  requestsByIp.set(ip, recent);
  return true;
}

function validateOrder(body) {
  const customer = body?.customer;
  const name = typeof customer?.name === "string" ? customer.name.trim() : "";
  const phone = typeof customer?.phone === "string" ? customer.phone.trim() : "";
  const email = typeof customer?.email === "string" ? customer.email.trim() : "";
  const note = typeof customer?.note === "string" ? customer.note.trim() : "";
  if (!name || name.length > 40) throw new Error("請填寫有效的訂購者姓名。");
  if (!/^[0-9+() -]{8,20}$/.test(phone)) throw new Error("請填寫有效的聯絡電話。");
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("請填寫有效的 Email 地址。");
  if (note.length > 160) throw new Error("備註不可超過 160 個字元。");
  if (!["到店自取", "內用取餐"].includes(body?.pickup)) throw new Error("請選擇取餐方式。");
  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 30) throw new Error("訂單品項無效。");

  const items = body.items.map((item) => {
    const category = typeof item.category === "string" ? item.category : "";
    const name = typeof item.name === "string" ? item.name : "";
    const basePrices = MENU[`${category}|${name}`];
    const qty = Number(item.qty);
    if (!basePrices || !Number.isInteger(qty) || qty < 1 || qty > 30) throw new Error("訂單品項或數量無效。");
    if (!SUGARS.has(item.sugar) || !ICES.has(item.ice)) throw new Error("甜度或冰量選項無效。");

    let basePrice;
    let size;
    if (basePrices.length === 1) {
      if (item.size !== "單一杯型") throw new Error("杯型選項無效。");
      basePrice = basePrices[0];
      size = "單一杯型";
    } else if (item.size === "中杯 M") {
      basePrice = basePrices[0];
      size = "中杯 M";
    } else if (item.size === "大杯 L") {
      basePrice = basePrices[1];
      size = "大杯 L";
    } else {
      throw new Error("杯型選項無效。");
    }

    const extras = Array.isArray(item.extras) ? item.extras : [];
    if (extras.length > 1 || extras.some((extra) => !EXTRAS.has(extra))) throw new Error("加料選項無效。");
    const unitPrice = basePrice + (extras.length ? 15 : 0);
    return {
      category,
      name,
      size,
      sugar: item.sugar,
      ice: item.ice,
      extras,
      qty,
      unitPrice
    };
  });

  return {
    pickup: body.pickup,
    customer: { name, phone, email, note },
    items,
    total: items.reduce((sum, item) => sum + item.unitPrice * item.qty, 0)
  };
}

function createTransport() {
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_APP_PASSWORD?.replace(/\s+/g, "");
  if (!user || !pass) return null;
  const port = Number(process.env.SMTP_PORT) || 465;
  const secure = process.env.SMTP_SECURE === undefined ? port === 465 : process.env.SMTP_SECURE === "true";
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 20000
  });
}

function formatOrder(order, orderNumber) {
  const { customer, items, pickup, total } = order;
  const itemText = items.map((item) => {
    const extras = item.extras.length ? `；加料：${item.extras.join("、")}` : "";
    return `• ${item.name}（${item.category}，${item.size}）× ${item.qty}｜${item.sugar}、${item.ice}${extras}｜NT$${item.unitPrice * item.qty}`;
  }).join("\n");
  const itemHtml = items.map((item) => {
    const extraText = item.extras.length ? `；加料：${item.extras.map(htmlEscape).join("、")}` : "";
    return `<tr><td style="padding:10px;border-bottom:1px solid #e8e8de"><strong>${htmlEscape(item.name)}</strong><br><span style="color:#788078;font-size:13px">${htmlEscape(item.category)} · ${htmlEscape(item.size)} · ${htmlEscape(item.sugar)} · ${htmlEscape(item.ice)}${extraText}</span></td><td style="padding:10px;border-bottom:1px solid #e8e8de;text-align:center">${item.qty}</td><td style="padding:10px;border-bottom:1px solid #e8e8de;text-align:right">NT$${item.unitPrice * item.qty}</td></tr>`;
  }).join("");
  const noteText = customer.note || "無";
  const noteHtml = customer.note ? htmlEscape(customer.note).replace(/\n/g, "<br>") : "無";
  return {
    itemText,
    itemHtml,
    noteText,
    noteHtml,
    customerName: customer.name,
    customerEmail: customer.email,
    customerPhone: customer.phone,
    pickup,
    total,
    orderNumber
  };
}

async function sendOrderEmails(order, orderNumber) {
  const smtpUser = process.env.SMTP_USER.trim();
  const notifyEmail = process.env.ORDER_NOTIFY_EMAIL?.trim() || smtpUser;
  const details = formatOrder(order, orderNumber);
  const commonHtml = `<div style="font-family:Arial,'Noto Sans TC',sans-serif;color:#23342b;max-width:640px;margin:auto"><h2 style="color:#315c43">UG 茶日常訂單</h2><p>訂單編號：<strong>${details.orderNumber}</strong></p><table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:10px;border-bottom:2px solid #315c43">飲品</th><th style="padding:10px;border-bottom:2px solid #315c43">數量</th><th style="text-align:right;padding:10px;border-bottom:2px solid #315c43">小計</th></tr></thead><tbody>${details.itemHtml}</tbody></table><p><strong>取餐方式：</strong>${htmlEscape(details.pickup)}</p><p><strong>備註：</strong>${details.noteHtml}</p><p style="font-size:20px;color:#315c43"><strong>合計：NT$${details.total}</strong></p></div>`;
  const customerText = `您好 ${details.customerName}，我們已收到您的訂單。\n\n訂單編號：${details.orderNumber}\n${details.itemText}\n\n取餐方式：${details.pickup}\n訂單金額：NT$${details.total}\n備註：${details.noteText}\n\n感謝您的訂購！`;
  const ownerText = `收到一筆新訂單。\n\n訂單編號：${details.orderNumber}\n訂購者：${details.customerName}\nEmail：${details.customerEmail}\n電話：${details.customerPhone}\n${details.itemText}\n\n取餐方式：${details.pickup}\n訂單金額：NT$${details.total}\n備註：${details.noteText}`;
  const transporter = createTransport();
  if (!transporter) throw new Error("Email 尚未設定，請聯絡店家。");
  await Promise.all([
    transporter.sendMail({
      from: { name: "UG 茶日常", address: smtpUser },
      to: details.customerEmail,
      subject: `已收到您的訂單 ${details.orderNumber}｜UG 茶日常`,
      text: customerText,
      html: commonHtml
    }),
    transporter.sendMail({
      from: { name: "UG 茶日常訂單通知", address: smtpUser },
      to: notifyEmail,
      replyTo: details.customerEmail,
      subject: `新訂單 ${details.orderNumber}｜${details.customerName}`,
      text: ownerText,
      html: `${commonHtml}<hr style="border:0;border-top:1px solid #e8e8de"><p><strong>訂購者：</strong>${htmlEscape(details.customerName)}<br><strong>Email：</strong>${htmlEscape(details.customerEmail)}<br><strong>電話：</strong>${htmlEscape(details.customerPhone)}</p>`
    })
  ]);
}

async function handleOrder(req, res) {
  if (!process.env.SMTP_USER || !process.env.SMTP_APP_PASSWORD) {
    return json(res, 503, { message: "訂單 Email 服務尚未設定，請稍後再試或聯絡店家。" });
  }
  if (!checkRateLimit(req)) {
    return json(res, 429, { message: "送出次數過多，請稍後再試。" });
  }
  try {
    const body = await readJson(req);
    const order = validateOrder(body);
    const orderNumber = `UG${randomInt(100000, 1000000)}`;
    await sendOrderEmails(order, orderNumber);
    return json(res, 200, { orderNumber, total: order.total });
  } catch (error) {
    const status = error.statusCode || (error.message?.startsWith("請") || error.message?.startsWith("訂單") || error.message?.startsWith("甜度") || error.message?.startsWith("杯型") || error.message?.startsWith("加料") ? 400 : 502);
    if (status >= 500) console.error("Order email delivery failed:", error.message);
    return json(res, status, {
      message: status === 400 || status === 429
        ? error.message
        : status === 413
          ? "訂單資料太大，請精簡備註後重試。"
          : "訂單 Email 寄送失敗，請稍後重試或聯絡店家。"
    });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true });
  if (req.method === "POST" && url.pathname === "/api/orders") return handleOrder(req, res);
  if (req.method === "GET" && STATIC_FILES[url.pathname]) {
    const { file, type } = STATIC_FILES[url.pathname];
    try {
      const data = await fs.promises.readFile(path.join(ROOT, file));
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": data.length,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin"
      });
      return res.end(data);
    } catch {
      return json(res, 404, { message: "找不到檔案。" });
    }
  }
  return json(res, 404, { message: "找不到頁面。" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`UG Tea ordering server is listening on port ${PORT}`);
});
