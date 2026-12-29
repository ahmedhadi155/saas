import { createApp } from "./app.ts";
import { ClaudeBrain } from "./brain.ts";
import { openDb } from "./db.ts";
import { DemoBrain } from "./demo.ts";
import { Orders } from "./orders.ts";

const demo = process.env.DEMO === "1";
const limit = Number(process.env.FREE_ORDERS_PER_MONTH || 10);
const port = Number(process.env.PORT || 3000);
const db = openDb(process.env.DB_PATH || "bon.db");
const orders = new Orders(db, demo ? new DemoBrain() : new ClaudeBrain(), limit);
orders.recover();
createApp(db, { orders, demo, limit, secureCookies: process.env.SECURE_COOKIES === "1", trustProxy: process.env.TRUST_PROXY === "1" })
  .listen(port, (err?: Error) => {
    if (err) throw err;
    console.log(`بون يعمل على http://localhost:${port}${demo ? " (وضع تجريبي: أجوبة ثابتة)" : ""}`);
  });
