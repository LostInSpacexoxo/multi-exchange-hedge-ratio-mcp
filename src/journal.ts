import { randomUUID } from "node:crypto";
import { mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { check } from "./domain.js";
import type { Owned, Order } from "./orders.js";
import type { DatabaseSync } from "node:sqlite";

function cap(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  check(
    Number.isSafeInteger(value) && value > 0 && value <= 1e9,
    "Invalid " + name,
  );
  return value;
}
export function limits() {
  return {
    perOrder: cap("MAX_ORDER_NOTIONAL", 100),
    session: cap("MAX_SESSION_NOTIONAL", 500),
    daily: cap("MAX_DAILY_NOTIONAL", 1000),
    open: cap("MAX_OPEN_ORDERS", 4),
  };
}
type Row = Owned & { ref: string };
export class Journal {
  private db?: DatabaseSync;
  private session = randomUUID();
  private path =
    process.env.HEDGE_JOURNAL ??
    join(homedir(), ".hedge-ratio", "orders.sqlite");
  private async connect() {
    if (!this.db) {
      check(
        this.path !== ":memory:" && this.path.trim(),
        "Journal path required",
      );
      const { DatabaseSync } = await import("node:sqlite");
      if (!this.db) {
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
        const db = new DatabaseSync(this.path);
        db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS orders (
 ref TEXT PRIMARY KEY, session TEXT NOT NULL, day TEXT NOT NULL,
 exchange TEXT NOT NULL, symbol TEXT NOT NULL, asset INTEGER, cents INTEGER NOT NULL,
 orderId TEXT, state TEXT NOT NULL
 ) STRICT;`);
        this.db = db;
      }
    }
    return this.db;
  }
  async reserve(legs: (Order & { notional: number })[]) {
    const db = await this.connect();
    const day = new Date().toISOString().slice(0, 10);
    const caps = limits();
    db.exec("BEGIN IMMEDIATE");
    try {
      const refs = legs.map(({ exchange, symbol, asset, notional }) => {
        const cents = Math.ceil(notional * 100);
        check(
          cents > 0 && cents <= caps.perOrder * 100,
          "Per-order notional cap exceeded",
        );
        const ref = randomUUID();
        db.prepare(
          "INSERT INTO orders VALUES (?,?,?,?,?,?,?,NULL,'pending')",
        ).run(ref, this.session, day, exchange, symbol, asset ?? null, cents);
        return ref;
      });
      const sums = db
        .prepare(
          `SELECT
 SUM(CASE WHEN session=? THEN cents ELSE 0 END) AS session,
 SUM(CASE WHEN day=? THEN cents ELSE 0 END) AS daily,
 COUNT(*) FILTER (WHERE state IN ('pending','open')) AS active
 FROM orders WHERE state!='skipped'`,
        )
        .get(this.session, day)!;
      check(
        Number(sums.session) <= caps.session * 100,
        "Session notional cap exceeded",
      );
      check(
        Number(sums.daily) <= caps.daily * 100,
        "Daily notional cap exceeded",
      );
      check(Number(sums.active) <= caps.open, "Open-order cap exceeded");
      db.exec("COMMIT");
      return refs;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  record(ref: string, state: "open" | "skipped" | "cancelled", id?: string) {
    this.db!.prepare(
      "UPDATE orders SET state=?, orderId=COALESCE(?,orderId) WHERE ref=?",
    ).run(state, id ?? null, ref);
  }
  async owned() {
    if (!this.db && !existsSync(this.path)) return [];
    const db = await this.connect();
    return db
      .prepare(
        "SELECT ref,exchange,symbol,asset,orderId FROM orders WHERE state='open' AND orderId IS NOT NULL",
      )
      .all() as unknown as Row[];
  }
  close() {
    this.db?.close();
    this.db = undefined;
  }
}
