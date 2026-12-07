const express = require("express");
const session = require("express-session");
const multer = require("multer");
const Database = require("better-sqlite3");
const TelegramBot = require("node-telegram-bot-api");
const nodemailer = require("nodemailer");
const path = require("path");
const fs = require("fs");
const dns = require("dns");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

dns.setDefaultResultOrder("ipv4first");

const app = express();
app.set("trust proxy", 1);

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "clever.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  short_description TEXT DEFAULT '',
  description TEXT DEFAULT '',
  image TEXT DEFAULT '',
  category TEXT DEFAULT 'Букеты',
  visible INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_name TEXT NOT NULL,
  customer_email TEXT DEFAULT '',
  phone TEXT NOT NULL,
  comment TEXT DEFAULT '',
  total INTEGER NOT NULL,
  items_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'Новый',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS product_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  image TEXT NOT NULL,
  is_main INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  zoom REAL NOT NULL DEFAULT 1,
  pos_x REAL NOT NULL DEFAULT 0,
  pos_y REAL NOT NULL DEFAULT 0,
  FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS product_imports (
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (source, source_id),
  FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE
);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    is_visible INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);


const initialCategories = [
  "Сборные букеты",
  "Монобукеты",
  "Розы",
  "Композиции",
  "Букеты невесты",
  "Новый год"
];

const insertCategory = db.prepare(`
  INSERT OR IGNORE INTO categories (name, sort_order)
  VALUES (?, ?)
`);

initialCategories.forEach((name, index) => {
  insertCategory.run(name, index);
});

function getColumns(tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all().map(row => row.name);
}

function addColumnIfMissing(tableName, columnName, definition) {
  if (!getColumns(tableName).includes(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    console.log(`Добавлен столбец ${tableName}.${columnName}`);
  }
}

addColumnIfMissing("products", "short_description", "TEXT DEFAULT ''");
addColumnIfMissing("products", "composition", "TEXT DEFAULT ''");
addColumnIfMissing("products", "size", "TEXT DEFAULT ''");
addColumnIfMissing("products", "care", "TEXT DEFAULT ''");
addColumnIfMissing("products", "in_stock", "INTEGER NOT NULL DEFAULT 1");
addColumnIfMissing("products", "categories", "TEXT DEFAULT ''");
addColumnIfMissing("orders", "customer_email", "TEXT DEFAULT ''");
db.prepare(`
  UPDATE products
  SET categories = '["' || REPLACE(category, '"', '\\"') || '"]'
  WHERE TRIM(COALESCE(categories, '')) = ''
    AND TRIM(COALESCE(category, '')) <> ''
`).run();addColumnIfMissing("orders", "items_json", "TEXT NOT NULL DEFAULT '[]'");
addColumnIfMissing("orders", "status", "TEXT NOT NULL DEFAULT 'Новый'");
addColumnIfMissing("orders", "created_at", "TEXT DEFAULT ''");
addColumnIfMissing(
  "orders",
  "delivery_method",
  "TEXT NOT NULL DEFAULT 'pickup'"
);

addColumnIfMissing(
  "orders",
  "delivery_address",
  "TEXT DEFAULT ''"
);

addColumnIfMissing(
  "orders",
  "recipient_name",
  "TEXT DEFAULT ''"
);

addColumnIfMissing(
  "orders",
  "recipient_phone",
  "TEXT DEFAULT ''"
);

addColumnIfMissing(
  "orders",
  "card_needed",
  "TEXT NOT NULL DEFAULT 'no'"
);

addColumnIfMissing(
  "orders",
  "card_text",
  "TEXT DEFAULT ''"
);
addColumnIfMissing(
  "orders",
  "delivery_date",
  "TEXT DEFAULT ''"
);

addColumnIfMissing(
  "orders",
  "delivery_time",
  "TEXT DEFAULT ''"
);

addColumnIfMissing(
  "orders",
  "recipient_type",
  "TEXT DEFAULT 'self'"
);

db.prepare(`
  INSERT INTO product_images (
    product_id,
    image,
    is_main,
    sort_order,
    zoom,
    pos_x,
    pos_y
  )
  SELECT id, image, 1, 0, 1, 0, 0
  FROM products
  WHERE TRIM(COALESCE(image, '')) <> ''
    AND NOT EXISTS (
      SELECT 1
      FROM product_images
      WHERE product_images.product_id = products.id
    )
`).run();

db.prepare(`
  UPDATE orders
  SET created_at = datetime('now', '+3 hours')
  WHERE created_at IS NULL OR TRIM(created_at) = ''
`).run();

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: process.env.SESSION_SECRET || "replace-this-secret-in-railway",
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: "auto",
    maxAge: 1000 * 60 * 60 * 12
  }
}));
app.get("/sitemap.xml", (_req, res) => {
  const products = db.prepare(`
    SELECT id
    FROM products
    WHERE visible = 1
    ORDER BY id ASC
  `).all();

  const urls = [
    "https://clever37.ru/",
    "https://clever37.ru/privacy.html",
    "https://clever37.ru/consent.html",
    "https://clever37.ru/offer.html",
    ...products.map(
      (product) => `https://clever37.ru/product.html?id=${product.id}`
    )
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((url) => `  <url><loc>${url}</loc></url>`).join("\n")}
</urlset>`;

  res.type("application/xml").send(xml);
});

app.use("/uploads", express.static(UPLOAD_DIR));
app.use("/assets", express.static(path.join(__dirname, "assets")));
app.use(express.static(__dirname));

const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "clever123";
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "";
const SMTP_HOST = process.env.SMTP_HOST || "";
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASSWORD = process.env.SMTP_PASSWORD || "";
const ORDER_EMAIL = process.env.ORDER_EMAIL || SMTP_USER;

const telegramBot = TELEGRAM_BOT_TOKEN
  ? new TelegramBot(TELEGRAM_BOT_TOKEN, { polling: false })
  : null;

const mailTransporter = SMTP_HOST && SMTP_USER && SMTP_PASSWORD
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: {
        user: SMTP_USER,
        pass: SMTP_PASSWORD
      },
      tls: {
        servername: SMTP_HOST
      },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 15000
    })
  : null;

function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.status(401).json({ error: "Требуется вход" });
}

function cleanText(value, maxLength = 2000) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);

  return Number.isFinite(number)
    ? Math.min(max, Math.max(min, number))
    : fallback;
}

function normalizeProductImages(value, legacyImage = "") {
  const source = Array.isArray(value) ? value : [];
  const images = [];
  const seen = new Set();

  source.slice(0, 5).forEach((item, index) => {
    const image = cleanText(item?.image, 1000);

    if (!image || seen.has(image)) return;

    seen.add(image);

    images.push({
      image,
      is_main: item?.is_main ? 1 : 0,
      sort_order: index,
      zoom: clampNumber(item?.zoom, 1, 2.5, 1),
      pos_x: clampNumber(item?.pos_x, -50, 50, 0),
      pos_y: clampNumber(item?.pos_y, -50, 50, 0)
    });
  });
    const fallbackImage = cleanText(legacyImage, 1000);

  if (!images.length && fallbackImage) {
    images.push({
      image: fallbackImage,
      is_main: 1,
      sort_order: 0,
      zoom: 1,
      pos_x: 0,
      pos_y: 0
    });
  }

  if (images.length) {
    let mainIndex = images.findIndex(item => item.is_main);

    if (mainIndex < 0) mainIndex = 0;

    images.forEach((item, index) => {
      item.is_main = index === mainIndex ? 1 : 0;
      item.sort_order = index;
    });
  }

  return images;
}

function attachImages(products) {
  if (!products.length) return products;

  const ids = products.map(product => Number(product.id));
  const placeholders = ids.map(() => "?").join(",");

  const rows = db.prepare(`
    SELECT id, product_id, image, is_main, sort_order, zoom, pos_x, pos_y
    FROM product_images
    WHERE product_id IN (${placeholders})
    ORDER BY product_id, is_main DESC, sort_order ASC, id ASC
  `).all(...ids);

  const grouped = new Map();

  rows.forEach(row => {
    const list = grouped.get(Number(row.product_id)) || [];

    list.push({
      id: Number(row.id),
      image: row.image,
      is_main: Boolean(row.is_main),
      sort_order: Number(row.sort_order) || 0,
      zoom: Number(row.zoom) || 1,
      pos_x: Number(row.pos_x) || 0,
      pos_y: Number(row.pos_y) || 0
    });

    grouped.set(Number(row.product_id), list);
  });

  return products.map(product => {
    const images = grouped.get(Number(product.id)) || [];
    const main = images.find(item => item.is_main) || images[0];

    return {
      ...product,
      image: main?.image || product.image || "",
      images
    };
  });
}

function replaceProductImages(productId, images) {
  db.prepare(
    "DELETE FROM product_images WHERE product_id = ?"
  ).run(productId);

  const insert = db.prepare(`
    INSERT INTO product_images
      (product_id, image, is_main, sort_order, zoom, pos_x, pos_y)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  images.forEach(item => {
    insert.run(
      productId,
      item.image,
      item.is_main,
      item.sort_order,
      item.zoom,
      item.pos_x,
      item.pos_y
    );
  });
}

const OLD_STORE_ORIGIN = "https://cveti-ivanovo.ru";
const FLORIA_API = "https://admin.floria.pro/api";
const FLORIA_PUBLIC_KEY = "1cOkQhtqh4Oj7vDLLFHHNAy9nUMmVZ39";

function createFloriaProjectHeader() {
  const payload = Buffer.from(JSON.stringify({
    domain: OLD_STORE_ORIGIN,
    timestamp: Date.now(),
    platform: "floria",
    nonce: crypto.randomBytes(16).toString("hex")
  })).toString("base64");

  const signature = crypto
    .createHmac("sha256", FLORIA_PUBLIC_KEY)
    .update(payload)
    .digest("hex");

  return `${payload}.${signature}`;
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function importedProductCategory(product) {
  const name = String(product?.name || product?.pagetitle || "").toLowerCase();

  if (name.includes("невест")) return "Букеты невесты";

  if (
    /компози|корзин|короб|сумоч|ящик|кашпо|шляпн/.test(name)
  ) {
    return "Композиции";
  }

  if (name.includes("роз")) return "Розы";

  const composition = Array.isArray(product?.composition)
    ? product.composition.filter(item => item?.sostav)
    : [];

  if (composition.length === 1) return "Монобукеты";

  if (
    /тюльпан|диантус|гербер|гипсофил|ромаш|хризантем|пион|альстромер/.test(name)
  ) {
    return "Монобукеты";
  }

  return "Сборные букеты";
}

function importedComposition(product) {
  if (!Array.isArray(product?.composition)) return "";

  return product.composition
    .filter(item => item?.sostav)
    .map(item => {
      const quantity = Number(item?.kolichestvo);
      return quantity > 0
        ? `${item.sostav} — ${quantity} шт.`
        : String(item.sostav);
    })
    .join("\n");
}

async function fetchFloriaProducts(offset, limit) {
  const params = new URLSearchParams({
    categoryId: "0",
    sortBy: JSON.stringify({
      name: "По умолчанию",
      sortby: "rank",
      dir: "asc"
    }),
    selectedStatus: JSON.stringify({
      title: "Все товары",
      name: "all",
      count: 0,
      condition: { deleted: 0 }
    }),
    limit: String(limit),
    offset: String(offset),
    needComposition: "1",
    publishedOnly: "1"
  });

  const response = await fetch(`${FLORIA_API}/products?${params}`, {
    headers: {
      "Content-Type": "application/json",
      customOrigin: OLD_STORE_ORIGIN,
      "X-Floria-Project": createFloriaProjectHeader()
    },
    signal: AbortSignal.timeout(30000)
  });

  if (!response.ok) {
    throw new Error(`Старый сайт ответил с ошибкой ${response.status}`);
  }

  const data = await response.json();
  return Array.isArray(data?.products) ? data.products : [];
}

async function downloadImportedImages(product) {
  const sourceImages = Array.isArray(product?.images)
    ? product.images.filter(item => item?.url).slice(0, 5)
    : [];
  const saved = [];

  for (let index = 0; index < sourceImages.length; index += 1) {
    const source = sourceImages[index];
    const url = `${FLORIA_API}${source.url}?width=1200&height=1200&format=webp`;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(30000)
    });

    if (!response.ok) continue;

    const filename = `floria-${product.id}-${index}-${Date.now()}.webp`;
    const filePath = path.join(UPLOAD_DIR, filename);
    const buffer = Buffer.from(await response.arrayBuffer());

    fs.writeFileSync(filePath, buffer);
    saved.push({
      image: `/uploads/${filename}`,
      is_main: index === 0 ? 1 : 0,
      sort_order: saved.length,
      zoom: 1,
      pos_x: 0,
      pos_y: 0
    });
  }

  if (saved.length) saved[0].is_main = 1;
  return saved;
}

function formatPrice(value) {
  return `${Number(value || 0).toLocaleString("ru-RU")} ₽`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatOrderDate(value) {
  const match = String(value || "").match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/
  );

  if (!match) return String(value || "Дата не указана");

  return `${match[3]}.${match[2]}.${match[1]} в ${match[4]}:${match[5]}`;
}

function parseItems(itemsJson) {
  try {
    const items = JSON.parse(itemsJson || "[]");
    return Array.isArray(items) ? items : [];
  } catch (error) {
    console.error("Ошибка чтения состава заказа:", error);
    return [];
  }
}

function buildTelegramMessage(order) {
  const itemsText = order.items
    .map(item =>
      `💐 ${item.name} × ${item.qty} — ${formatPrice(item.price * item.qty)}`
    )
    .join("\n");

  return [
    "🌸 КЛЕВЕР",
    "",
    `Новый заказ №${order.id}`,
    `🕒 ${formatOrderDate(order.created_at)}`,
    "",
    `👤 ${order.customer_name}`,
    `📞 ${order.phone}`,
    `🚚 Получение: ${
  order.delivery_method === "delivery"
    ? "Доставка"
    : "Самовывоз"
}`,
    order.delivery_date
  ? `📅 Дата получения: ${order.delivery_date}`
  : "",

order.delivery_time
  ? `⏰ Интервал: ${order.delivery_time.replace("-", " до ")}`
  : "",

order.delivery_method === "delivery"
  ? `📍 Адрес: ${order.delivery_address || "Не указан"}`
  : "",

order.delivery_method === "delivery"
  ? `👤 Получатель: ${order.recipient_name || "Не указан"}`
  : "",

order.delivery_method === "delivery"
  ? `📞 Телефон получателя: ${order.recipient_phone || "Не указан"}`
  : "",

`💌 Открытка: ${
  order.card_needed === "yes" ? "Да" : "Нет"
}`,

order.card_needed === "yes"
  ? `✍️ Текст открытки: ${order.card_text || "Не указан"}`
  : "",    "",
    itemsText,
    "",
    `💰 Итого: ${formatPrice(order.total)}`,
    order.comment
      ? `💬 ${order.comment}`
      : "💬 Комментарий не указан"
  ].join("\n");
}

function buildEmailHtml(order) {
  const rows = order.items.map(item => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #eee">
        ${escapeHtml(item.name)}
      </td>

      <td style="padding:10px;border-bottom:1px solid #eee;text-align:center">
        ${item.qty}
      </td>

      <td style="padding:10px;border-bottom:1px solid #eee;text-align:right">
        ${formatPrice(item.price * item.qty)}
      </td>
    </tr>
  `).join("");

  return `
    <div style="font-family:Arial,sans-serif;max-width:650px;margin:auto;background:#f6f3ee;padding:24px">
      <div style="background:#fff;border-radius:20px;padding:28px">
        <h1 style="color:#35543d;margin:0 0 8px">КЛЕВЕР</h1>

        <h2 style="color:#35543d;margin:0 0 8px">
          Новый заказ №${order.id}
        </h2>

        <p style="color:#777;margin-top:0">
          ${escapeHtml(formatOrderDate(order.created_at))}
        </p>

        <p>
          <strong>Клиент:</strong>
          ${escapeHtml(order.customer_name)}
        </p>

        <p>
          <strong>Телефон:</strong>
          ${escapeHtml(order.phone)}
        </p>

        <p>
          <strong>Комментарий:</strong>
          ${order.comment
            ? escapeHtml(order.comment)
            : "Не указан"}
        </p>
        <p>
  <strong>Получение:</strong>
  ${order.delivery_method === "delivery" ? "Доставка" : "Самовывоз"}
</p>

<p>
  <strong>Дата получения:</strong>
  ${order.delivery_date ? escapeHtml(order.delivery_date) : "Не указана"}
</p>

<p>
  <strong>Время получения:</strong>
  ${order.delivery_time ? escapeHtml(order.delivery_time) : "Не указано"}
</p>
${order.delivery_method === "delivery" ? `
<p>
  <strong>Адрес:</strong>
  ${escapeHtml(order.delivery_address || "Не указан")}
</p>

<p>
  <strong>Получатель:</strong>
  ${escapeHtml(order.recipient_name || "Не указан")}
</p>

<p>
  <strong>Телефон получателя:</strong>
  ${escapeHtml(order.recipient_phone || "Не указан")}
</p>
` : ""}

<p>
  <strong>Открытка:</strong>
  ${order.card_needed === "yes" ? "Да" : "Нет"}
</p>

${order.card_needed === "yes" ? `
<p>
  <strong>Текст открытки:</strong>
  ${escapeHtml(order.card_text || "Не указан")}
</p>
` : ""}
        <table style="width:100%;border-collapse:collapse;margin-top:20px">
          <thead>
            <tr>
              <th style="padding:10px;text-align:left;background:#fdf6f8">
                Товар
              </th>

              <th style="padding:10px;text-align:center;background:#fdf6f8">
                Количество
              </th>

              <th style="padding:10px;text-align:right;background:#fdf6f8">
                Сумма
              </th>
            </tr>
          </thead>

          <tbody>${rows}</tbody>
        </table>

        <p style="font-size:20px;color:#35543d">
          <strong>Итого: ${formatPrice(order.total)}</strong>
        </p>
      </div>
    </div>
  `;
}

function buildCustomerEmailHtml(order) {
  const rows = order.items.map(item => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #eee">
        ${escapeHtml(item.name)}
      </td>
      <td style="padding:10px;border-bottom:1px solid #eee;text-align:center">
        ${item.qty}
      </td>
      <td style="padding:10px;border-bottom:1px solid #eee;text-align:right">
        ${formatPrice(item.price * item.qty)}
      </td>
    </tr>
  `).join("");

  return `
    <div style="font-family:Arial,sans-serif;max-width:650px;margin:auto;background:#f6f3ee;padding:24px">
      <div style="background:#fff;border-radius:20px;padding:28px">
        <h1 style="color:#35543d;margin:0 0 8px">КЛЕВЕР</h1>

        <h2 style="color:#35543d">
          Ваш заказ №${order.id} получен
        </h2>

        <p>
          ${escapeHtml(order.customer_name)}, спасибо за заказ!
          Мы получили его и свяжемся с вами при необходимости.
        </p>

        <p><strong>Получение:</strong>
          ${order.delivery_method === "delivery" ? "Доставка" : "Самовывоз"}
        </p>

        <p><strong>Дата:</strong> ${escapeHtml(order.delivery_date || "Не указана")}</p>
        <p><strong>Время:</strong> ${escapeHtml(order.delivery_time || "Не указано")}</p>

        ${order.delivery_method === "delivery" ? `
          <p><strong>Адрес:</strong> ${escapeHtml(order.delivery_address || "Не указан")}</p>
        ` : ""}

        <table style="width:100%;border-collapse:collapse;margin-top:20px">
          <thead>
            <tr>
              <th style="padding:10px;text-align:left;background:#fdf6f8">Товар</th>
              <th style="padding:10px;text-align:center;background:#fdf6f8">Количество</th>
              <th style="padding:10px;text-align:right;background:#fdf6f8">Сумма</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>

        <p style="font-size:20px;color:#35543d">
          <strong>Итого: ${formatPrice(order.total)}</strong>
        </p>

        <p style="margin-top:24px;color:#777">
          Салон цветов КЛЕВЕР
        </p>
      </div>
    </div>
  `;
}
async function sendTelegramNotification(order) {
  if (!telegramBot || !TELEGRAM_CHAT_ID) return;

  await telegramBot.sendMessage(
    TELEGRAM_CHAT_ID,
    buildTelegramMessage(order)
  );
}

async function sendEmailNotification(order) {
  if (!mailTransporter || !ORDER_EMAIL) return;

  await mailTransporter.sendMail({
    from: `"КЛЕВЕР" <${SMTP_USER}>`,
    to: ORDER_EMAIL,
    subject: `Новый заказ №${order.id} на ${formatPrice(order.total)}`,
    text: buildTelegramMessage(order),
    html: buildEmailHtml(order)
  });
}
async function sendCustomerEmailNotification(order) {
  if (!mailTransporter || !order.customer_email) return;

  await mailTransporter.sendMail({
    from: `"КЛЕВЕР" <${SMTP_USER}>`,
    to: order.customer_email,
    subject: `Ваш заказ №${order.id} получен — КЛЕВЕР`,
    text: `Ваш заказ №${order.id} получен. Спасибо за заказ! Итоговая сумма: ${formatPrice(order.total)}.`,
    html: buildCustomerEmailHtml(order)
  });
}
function sendOrderNotifications(order) {
  Promise.allSettled([
    sendTelegramNotification(order),
    sendEmailNotification(order),
    sendCustomerEmailNotification(order)
  ]).then(results => {
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        console.error(
         index === 0
  ? "Ошибка Telegram:"
  : index === 1
    ? "Ошибка Email магазина:"
    : "Ошибка Email покупателю:",
          result.reason
        );
      }
    });
  });
}

const storage = multer.diskStorage({
  destination: (_, __, callback) => callback(null, UPLOAD_DIR),

  filename: (_, file, callback) => {
    const extension =
      path.extname(file.originalname).toLowerCase() || ".jpg";

    callback(
      null,
      `${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`
    );
  }
});

const upload = multer({
  storage,

  limits: {
    fileSize: 20 * 1024 * 1024
  },

  fileFilter: (_, file, callback) => {
    if (!file.mimetype.startsWith("image/")) {
      return callback(
        new Error("Можно загружать только изображения")
      );
    }

    callback(null, true);
  }
});

app.get("/api/health", (_, res) => {
  res.json({ ok: true });
});

app.post("/api/login", (req, res, next) => {
  const username = cleanText(req.body?.username, 100);
  const password = String(req.body?.password || "");

  if (
    username !== ADMIN_USER ||
    password !== ADMIN_PASSWORD
  ) {
    return res.status(401).json({
      error: "Неверный логин или пароль"
    });
  }

  req.session.regenerate(error => {
    if (error) return next(error);

    req.session.isAdmin = true;

    req.session.save(saveError => {
      if (saveError) return next(saveError);

      res.json({ success: true });
    });
  });
});

app.post("/api/logout", (req, res, next) => {
  req.session.destroy(error => {
    if (error) return next(error);

    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

app.get("/__backup_download", (req, res) => {
  const key = req.query.key;

  if (!process.env.BACKUP_KEY || key !== process.env.BACKUP_KEY) {
    return res.status(403).send("Forbidden");
  }

  try {
    const archivePath = path.join("/tmp", "clever-data-backup.tar.gz");

    execFileSync("tar", [
      "-czf",
      archivePath,
      "-C",
      DATA_DIR,
      "."
    ]);

    res.download(archivePath, "clever-data-backup.tar.gz");
  } catch (err) {
    console.error("Backup error:", err);
    res.status(500).send("Backup error");
  }
});
app.get("/api/me", (req, res) => {
  res.json({
    isAdmin: Boolean(req.session?.isAdmin)
  });
});


function escapeYml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

app.get("/feed.xml", (req, res) => {
  try {
    const products = attachImages(
      db.prepare(`
        SELECT id, name, price, description,
               short_description, image, in_stock
        FROM products
        WHERE visible = 1 AND price > 0
        ORDER BY sort_order ASC, id DESC
      `).all()
    );

    const origin = "https://clever37.ru";

    const offers = products.map(product => {
      const id = Number(product.id);
      const url = `${origin}/product.html?id=${id}`;
      const price = Number(product.price);
      const available = Number(product.in_stock) === 1;

      let picture = "";
      const image = String(product.image || "").trim();

      if (image && !image.startsWith("data:")) {
        try {
          const imageUrl = new URL(image, origin);
          if (["http:", "https:"].includes(imageUrl.protocol)) {
            picture = `<picture>${escapeYml(imageUrl.href)}</picture>`;
          }
        } catch (error) {
          console.error("YML image error:", id, error);
        }
      }

      const description = product.description ||
                          product.short_description ||
                          product.name;

      return `
        <offer id="${id}" available="${available}">
          <name>${escapeYml(product.name)}</name>
          <url>${escapeYml(url)}</url>
          <price>${price}</price>
          <currencyId>RUR</currencyId>
          <categoryId>1</categoryId>
          <vendor>КЛЕВЕР</vendor>
          ${picture}
          <description>${escapeYml(description)}</description>
        </offer>`;
    }).join("\n");

    const date = new Date().toISOString()
      .replace("T", " ")
      .slice(0, 16);

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<yml_catalog date="${date}">
  <shop>
    <name>Салон цветов КЛЕВЕР</name>
    <company>Салон цветов КЛЕВЕР</company>
    <url>${origin}</url>
    <currencies>
      <currency id="RUR" rate="1"/>
    </currencies>
    <categories>
      <category id="1">Цветы и букеты</category>
    </categories>
    <offers>
      ${offers}
    </offers>
  </shop>
</yml_catalog>`;

    res.type("application/xml; charset=utf-8").send(xml);
  } catch (error) {
    console.error("YML feed error:", error);
    res.status(500).send("Feed generation error");
  }
});

app.get("/api/categories", (_req, res) => {
  const categories = db.prepare(`
    SELECT id, name, sort_order
    FROM categories
    WHERE is_visible = 1
    ORDER BY sort_order ASC, id ASC
  `).all();

  res.json(categories);
});

app.get("/api/admin/categories", requireAdmin, (_req, res) => {
  const categories = db.prepare(`
    SELECT id, name, is_visible, sort_order
    FROM categories
    ORDER BY sort_order ASC, id ASC
  `).all();

  res.json(categories);
});

app.post("/api/admin/categories", requireAdmin, (req, res) => {
  const name = cleanText(req.body?.name, 80);

  if (!name) {
    return res.status(400).json({
      error: "Укажите название категории"
    });
  }

  const existing = db.prepare(
    "SELECT id FROM categories WHERE name = ? COLLATE NOCASE"
  ).get(name);

  if (existing) {
    return res.status(409).json({
      error: "Такая категория уже существует"
    });
  }

  const order = db.prepare(
    "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM categories"
  ).get().next;

  const result = db.prepare(`
    INSERT INTO categories (name, sort_order)
    VALUES (?, ?)
  `).run(name, order);

  res.status(201).json({
    success: true,
    id: Number(result.lastInsertRowid)
  });
});

app.get("/api/products", (_, res) => {
  const products = db.prepare(`
    SELECT
      id,
      name,
      price,
      short_description,
      description,
      composition,
      size,
      care,
      image,
      category,
      categories,
      visible,
      in_stock,
      sort_order
    FROM products
    WHERE visible = 1
    ORDER BY sort_order ASC, id DESC
  `).all();

  res.json(attachImages(products));
});

app.get("/api/admin/products", requireAdmin, (_, res) => {
  const products = db.prepare(`
    SELECT
      id,
      name,
      price,
      short_description,
      description,
      composition,
      size,
      care,
      image,
      category,
      categories,
      visible,
      in_stock,
      sort_order,
      created_at
    FROM products
    ORDER BY sort_order ASC, id DESC
  `).all();

  res.json(attachImages(products));
});

app.post("/api/admin/import-floria", requireAdmin, async (req, res, next) => {
  try {
    const offset = Math.max(0, Math.round(Number(req.body?.offset) || 0));
    const limit = Math.min(
      10,
      Math.max(1, Math.round(Number(req.body?.limit) || 4))
    );
    const sourceProducts = await fetchFloriaProducts(offset, limit);
    let imported = 0;
    let skipped = 0;
    const errors = [];

    for (const sourceProduct of sourceProducts) {
      const sourceId = String(sourceProduct?.id || "");

      if (!sourceId) {
        errors.push("Товар без идентификатора пропущен");
        continue;
      }

      const alreadyImported = db.prepare(`
        SELECT product_id
        FROM product_imports
        WHERE source = ? AND source_id = ?
      `).get("floria", sourceId);

      if (alreadyImported) {
        skipped += 1;
        continue;
      }

      const name = cleanText(
        sourceProduct.name || sourceProduct.pagetitle,
        200
      );
      const price = Math.round(Number(sourceProduct.price));

      if (!name || !Number.isFinite(price) || price <= 0) {
        errors.push(`Товар ${sourceId}: нет названия или цены`);
        continue;
      }

      const existing = db.prepare(`
        SELECT id
        FROM products
        WHERE TRIM(name) = ? AND price = ?
        LIMIT 1
      `).get(name, price);

      if (existing) {
        db.prepare(`
          INSERT OR IGNORE INTO product_imports
            (source, source_id, product_id)
          VALUES (?, ?, ?)
        `).run("floria", sourceId, existing.id);
        skipped += 1;
        continue;
      }

      let images = [];

      try {
        images = await downloadImportedImages(sourceProduct);
      } catch (error) {
        console.error(`Ошибка фото товара ${sourceId}:`, error);
      }

      const createImportedProduct = db.transaction(() => {
        const image = images[0]?.image || "";
        const description = stripHtml(
          sourceProduct.description || sourceProduct.introtext
        );
        const shortDescription = stripHtml(sourceProduct.introtext)
          .slice(0, 500);
        const result = db.prepare(`
          INSERT INTO products (
            name,
            price,
            short_description,
            description,
            composition,
            size,
            care,
            image,
            category,
            visible,
            in_stock,
            sort_order
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          name,
          price,
          shortDescription,
          description,
          importedComposition(sourceProduct),
          "",
          "",
          image,
          importedProductCategory(sourceProduct),
          1,
          sourceProduct.not_available ? 0 : 1,
          Math.round(Number(sourceProduct.rank) || 0)
        );
        const productId = Number(result.lastInsertRowid);

        replaceProductImages(productId, images);
        db.prepare(`
          INSERT INTO product_imports (source, source_id, product_id)
          VALUES (?, ?, ?)
        `).run("floria", sourceId, productId);

        return productId;
      });

      try {
        createImportedProduct();
        imported += 1;
      } catch (error) {
        images.forEach(item => {
          if (!item.image.startsWith("/uploads/")) return;
          fs.unlink(
            path.join(UPLOAD_DIR, path.basename(item.image)),
            () => {}
          );
        });
        errors.push(`Товар «${name}» не перенесён`);
        console.error(`Ошибка импорта товара ${sourceId}:`, error);
      }
    }

    res.json({
      success: true,
      imported,
      skipped,
      errors,
      nextOffset: offset + sourceProducts.length,
      done: sourceProducts.length < limit
    });
  } catch (error) {
    next(error);
  }
});

app.post(
  "/api/admin/upload",
  requireAdmin,
  upload.single("image"),
  (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        error: "Файл не выбран"
      });
    }

    res.json({
      url: `/uploads/${req.file.filename}`
    });
  }
);

app.post("/api/admin/products", requireAdmin, (req, res) => {
  const name = cleanText(req.body?.name, 200);
  const price = Math.round(Number(req.body?.price));

  const shortDescription = cleanText(
    req.body?.short_description,
    500
  );

  const description = cleanText(
    req.body?.description,
    5000
  );

  const composition = cleanText(
    req.body?.composition,
    5000
  );

  const size = cleanText(req.body?.size, 1000);
  const care = cleanText(req.body?.care, 5000);

  const images = normalizeProductImages(
    req.body?.images,
    req.body?.image
  );

  const image =
    images.find(item => item.is_main)?.image ||
    images[0]?.image ||
    "";

  const category = cleanText(
    req.body?.category || "Букеты",
    100
  );
const categories = Array.isArray(req.body?.categories)
  ? [...new Set(
      req.body.categories
        .map(item => cleanText(item, 100))
        .filter(Boolean)
    )]
  : [category];

if (!categories.length) {
  categories.push(category);
}

const categoriesJson = JSON.stringify(categories);
  const visible = req.body?.visible ? 1 : 0;
  const inStock = req.body?.in_stock === false ? 0 : 1;
  const sortOrder = Math.round(
    Number(req.body?.sort_order) || 0
  );

  if (
    !name ||
    !Number.isFinite(price) ||
    price <= 0
  ) {
    return res.status(400).json({
      error: "Укажите название и цену"
    });
  }

  const createProduct = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO products (
        name,
        price,
        short_description,
        description,
        composition,
        size,
        care,
        image,
        category,
        categories,
        visible,
        in_stock,
        sort_order
      )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     `).run(
      name,
      price,
      shortDescription,
      description,
      composition,
      size,
      care,
      image,
      category,
      categoriesJson,
      visible,
      inStock,
      sortOrder
    );

    const productId = Number(result.lastInsertRowid);

    replaceProductImages(productId, images);

    return productId;
  });

  const id = createProduct();

  res.status(201).json({
    success: true,
    id
  });
});

app.put(
  "/api/admin/products/:id",
  requireAdmin,
  (req, res) => {
    const id = Number(req.params.id);
    const name = cleanText(req.body?.name, 200);
    const price = Math.round(Number(req.body?.price));

    const shortDescription = cleanText(
      req.body?.short_description,
      500
    );

    const description = cleanText(
      req.body?.description,
      5000
    );

    const composition = cleanText(
      req.body?.composition,
      5000
    );

    const size = cleanText(req.body?.size, 1000);
    const care = cleanText(req.body?.care, 5000);

    const images = normalizeProductImages(
      req.body?.images,
      req.body?.image
    );

    const image =
      images.find(item => item.is_main)?.image ||
      images[0]?.image ||
      "";

    const category = cleanText(
      req.body?.category || "Букеты",
      100
    );
    const categories = Array.isArray(req.body?.categories)
  ? [...new Set(
      req.body.categories
        .map(item => cleanText(item, 100))
        .filter(Boolean)
    )]
  : [category];

if (!categories.length) {
  categories.push(category);
}

const categoriesJson = JSON.stringify(categories);
    const visible = req.body?.visible ? 1 : 0;
    const inStock = req.body?.in_stock === false ? 0 : 1;

    const sortOrder = Math.round(
      Number(req.body?.sort_order) || 0
    );

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: "Некорректный товар"
      });
    }

    if (
      !name ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      return res.status(400).json({
        error: "Укажите название и цену"
      });
    }

    const updateProduct = db.transaction(() => {
      const result = db.prepare(`
        UPDATE products
        SET
          name = ?,
          price = ?,
          short_description = ?,
          description = ?,
          composition = ?,
          size = ?,
          care = ?,
          image = ?,
          category = ?,
          categories = ?,
          visible = ?,
          in_stock = ?,
          sort_order = ?
        WHERE id = ?
      `).run(
        name,
        price,
        shortDescription,
        description,
        composition,
        size,
        care,
        image,
        category,
        categoriesJson,
        visible,
        inStock,
        sortOrder,
        id
      );

      if (!result.changes) return false;

      replaceProductImages(id, images);

      return true;
    });

    if (!updateProduct()) {
      return res.status(404).json({
        error: "Товар не найден"
      });
    }

    res.json({ success: true });
  }
);
app.put(
  "/api/admin/products-order",
  requireAdmin,
  (req, res) => {
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map(Number)
      : [];

    if (
      !ids.length ||
      ids.some(id => !Number.isInteger(id) || id <= 0)
    ) {
      return res.status(400).json({
        error: "Некорректный порядок товаров"
      });
    }

    const updateOrder = db.transaction(() => {
      const update = db.prepare(`
        UPDATE products
        SET sort_order = ?
        WHERE id = ?
      `);

      ids.forEach((id, index) => {
        update.run(index, id);
      });
    });

    updateOrder();

    res.json({
      success: true
    });
  }
);
app.delete("/api/admin/products/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({
      error: "Некорректный товар"
    });
  }

  const productImages = db.prepare(`
    SELECT image
    FROM product_images
    WHERE product_id = ?

    UNION

    SELECT image
    FROM products
    WHERE id = ?
  `).all(id, id);

  const result = db.prepare(
    "DELETE FROM products WHERE id = ?"
  ).run(id);

  if (!result.changes) {
    return res.status(404).json({
      error: "Товар не найден"
    });
  }

  productImages.forEach(item => {
    if (!item?.image?.startsWith("/uploads/")) return;

    const filePath = path.join(
      UPLOAD_DIR,
      path.basename(item.image)
    );

    fs.unlink(filePath, () => {});
  });

  res.json({ success: true });
});

app.post("/api/orders", (req, res) => {
  const customerName = cleanText(
    req.body?.customer_name,
    200
  );

  const customerEmail = cleanText(req.body?.customer_email, 254).trim().toLowerCase();
  const phone = cleanText(req.body?.phone, 100);
  const comment = cleanText(req.body?.comment, 2000);
  const items = req.body?.items;
  const deliveryDate = cleanText(req.body?.delivery_date, 20);
const deliveryTime = cleanText(req.body?.delivery_time, 30);
const recipientType = cleanText(req.body?.recipient_type, 20);

  if (!customerName || !phone) {
    return res.status(400).json({
      error: "Введите имя и телефон"
    });
  }

  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
  return res.status(400).json({
    error: "Проверьте адрес электронной почты"
  });
} 
  if (!Array.isArray(items) || !items.length) {
    return res.status(400).json({
      error: "Корзина пуста"
    });
  }

  const productIds = [
    ...new Set(
      items
        .map(item => Number(item.id))
        .filter(id => Number.isInteger(id) && id > 0)
    )
  ];

  if (!productIds.length) {
    return res.status(400).json({
      error: "В заказе нет корректных товаров"
    });
  }

  const placeholders = productIds
    .map(() => "?")
    .join(",");

  const actualProducts = db.prepare(`
    SELECT id, name, price
    FROM products
    WHERE id IN (${placeholders})
      AND visible = 1
  `).all(...productIds);

  const productMap = new Map(
    actualProducts.map(product => [
      Number(product.id),
      product
    ])
  );

  const normalizedItems = items
    .map(item => {
      const product = productMap.get(Number(item.id));

      if (!product) return null;

      return {
        id: Number(product.id),
        name: product.name,
        price: Number(product.price),
        qty: Math.max(
          1,
          Math.min(
            99,
            Math.round(
              Number(item.qty ?? item.quantity) || 1
            )
          )
        )
      };
    })
    .filter(Boolean);

  if (!normalizedItems.length) {
    return res.status(400).json({
      error:
        "Товары из корзины больше недоступны. Обновите страницу."
    });
  }

  const total = normalizedItems.reduce(
    (sum, item) => sum + item.price * item.qty,
    0
  );

  const createdAt = db.prepare(`
    SELECT datetime('now', '+3 hours') AS value
  `).get().value;
  const deliveryMethod =
  req.body?.delivery_method === "delivery"
    ? "delivery"
    : "pickup";

const deliveryAddress =
  String(req.body?.delivery_address || "").trim();

const recipientName =
  String(req.body?.recipient_name || "").trim();

const recipientPhone =
  String(req.body?.recipient_phone || "").trim();

const cardNeeded =
  req.body?.card_needed === "yes"
    ? "yes"
    : "no";

const cardText =
  String(req.body?.card_text || "").trim();

if (
  deliveryMethod === "delivery" &&
  (!deliveryAddress || !recipientName || !recipientPhone)
) {
  return res.status(400).json({
    error: "Укажите адрес, имя и телефон получателя"
  });
}

if (cardNeeded === "yes" && !cardText) {
  return res.status(400).json({
    error: "Укажите текст для открытки"
  });
}
  const result = db.prepare(`
  INSERT INTO orders (
    customer_name,
    customer_email,
    phone,
    comment,
    delivery_method,
    delivery_date,
    delivery_time,
    recipient_type,
    delivery_address,
    recipient_name,
    recipient_phone,
    card_needed,
    card_text,
    total,
    items_json,
    status,
    created_at
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  customerName,
  customerEmail,
  phone,
  comment,
  deliveryMethod,
    deliveryDate,
deliveryTime,
recipientType,
    deliveryAddress,
  recipientName,
  recipientPhone,
  cardNeeded,
  cardText,
  total,
  JSON.stringify(normalizedItems),
  "Новый",
  createdAt
);  
  const order = {
    id: Number(result.lastInsertRowid),
    customer_name: customerName,
    customer_email: customerEmail,
    phone,
    comment,
    delivery_method: deliveryMethod,
    delivery_date: deliveryDate,
delivery_time: deliveryTime,
recipient_type: recipientType,
delivery_address: deliveryAddress,
recipient_name: recipientName,
recipient_phone: recipientPhone,
card_needed: cardNeeded,
card_text: cardText,    total,
    items: normalizedItems,
    status: "Новый",
    created_at: createdAt
  };

  sendOrderNotifications(order);

  res.status(201).json({
    success: true,
    orderId: order.id,
    created_at: createdAt
  });
});

app.get("/api/admin/orders", requireAdmin, (_, res) => {
  const rows = db.prepare(`
    SELECT
      id,
      customer_name,
      customer_email,
      phone,
      comment,
      delivery_method,
      delivery_date,
delivery_time,
delivery_address,
recipient_name,
recipient_phone,
card_needed,
card_text,      total,
      items_json,
      status,
      created_at
    FROM orders
    ORDER BY id DESC
  `).all();

  res.json(
    rows.map(row => ({
      id: row.id,
      customer_name: row.customer_name,
      customer_email: row.customer_email || "",
      phone: row.phone,
      comment: row.comment || "",
      delivery_method: row.delivery_method || "pickup",
      delivery_date: row.delivery_date || "",
delivery_time: row.delivery_time || "",
      delivery_address: row.delivery_address || "",
recipient_name: row.recipient_name || "",
recipient_phone: row.recipient_phone || "",
card_needed: row.card_needed || "no",
card_text: row.card_text || "",
      total: row.total,
      status: row.status || "Новый",
      created_at: row.created_at,
      created_at_formatted: formatOrderDate(
        row.created_at
      ),
      items: parseItems(row.items_json)
    }))
  );
});

app.put(
  "/api/admin/orders/:id/status",
  requireAdmin,
  (req, res) => {
    const id = Number(req.params.id);
    const status = cleanText(req.body?.status, 50);

    const allowed = [
      "Новый",
      "Принят",
      "В работе",
      "Готов",
      "Доставлен",
      "Завершён",
      "Отменён"
    ];

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: "Некорректный заказ"
      });
    }

    if (!allowed.includes(status)) {
      return res.status(400).json({
        error: "Некорректный статус"
      });
    }

    
    const result = db.prepare(`
      UPDATE orders
      SET status = ?
      WHERE id = ?
    `).run(status, id);

    if (!result.changes) {
      return res.status(404).json({
        error: "Заказ не найден"
      });
    }

    res.json({
      success: true,
      status
    });
  }
);
app.delete(
  "/api/admin/orders/:id",
  requireAdmin,
  (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: "Некорректный заказ"
      });
    }

    const result = db.prepare(`
      DELETE FROM orders
      WHERE id = ?
    `).run(id);

    if (!result.changes) {
      return res.status(404).json({
        error: "Заказ не найден"
      });
    }

    res.json({
      success: true
    });
  }
);
app.get("/admin", (_, res) => {
  res.sendFile(
    path.join(__dirname, "admin.html")
  );
});

app.use((err, req, res, next) => {
  console.error(err);

  if (res.headersSent) {
    return next(err);
  }

  if (
    err instanceof multer.MulterError &&
    err.code === "LIMIT_FILE_SIZE"
  ) {
    return res.status(400).json({
      error: "Файл слишком большой. Максимум 8 МБ"
    });
  }

  res.status(500).json({
    error: err.message || "Ошибка сервера"
  });
});

app.listen(PORT, () => {
  console.log(`КЛЕВЕР запущен на порту ${PORT}`);

  console.log(
    telegramBot && TELEGRAM_CHAT_ID
      ? "Telegram-уведомления настроены"
      : "Telegram-уведомления не настроены"
  );

  console.log(
    mailTransporter && ORDER_EMAIL
      ? "Email-уведомления настроены"
      : "Email-уведомления не настроены"
  );
});
