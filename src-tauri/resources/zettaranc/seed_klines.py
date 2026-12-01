import datetime
import json
import math
import os
import sqlite3
import sys


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


ts_code = sys.argv[1]
bars = json.load(sys.stdin)
rows = []
for bar in bars:
    try:
        date = datetime.datetime.strptime(str(bar["date"])[:10], "%Y-%m-%d").strftime("%Y%m%d")
        values = [bar[key] for key in ("open", "high", "low", "close", "volume", "amount", "changePct")]
        if not all(finite_number(value) for value in values):
            continue
        open_, high, low, close, volume, amount, change_pct = values
        if min(open_, high, low, close) <= 0 or volume < 0 or amount < 0:
            continue
        rows.append((ts_code, date, open_, high, low, close, volume, amount, change_pct))
    except (KeyError, TypeError, ValueError):
        continue

if len(rows) < 120:
    raise SystemExit(f"有效日K不足120根：{len(rows)}")

with sqlite3.connect(os.environ["DB_PATH"]) as connection:
    connection.executemany(
        """
        INSERT OR REPLACE INTO daily_kline
        (ts_code, trade_date, open, high, low, close, vol, amount, pct_chg)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        rows,
    )
    connection.execute("DELETE FROM indicator_cache WHERE ts_code = ?", (ts_code,))
    connection.execute(
        "INSERT OR REPLACE INTO stock_basic (ts_code, name, market) VALUES (?, ?, ?)",
        (ts_code, ts_code, ts_code.rsplit(".", 1)[-1]),
    )
    connection.commit()

print(json.dumps({
    "count": len(rows),
    "from": rows[0][1],
    "to": rows[-1][1],
    "basis": "GoldEarth 日K（前复权）",
}, ensure_ascii=False))
