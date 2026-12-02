import datetime
import json
import math
import sys


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def daily_rows(ts_code, bars):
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
            rows.append({
                "ts_code": ts_code,
                "trade_date": date,
                "open": open_,
                "high": high,
                "low": low,
                "close": close,
                "vol": volume,
                "amount": amount,
                "pct_chg": change_pct,
            })
        except (KeyError, TypeError, ValueError):
            continue
    return rows


def main():
    from modules.datasource import dict_to_daily
    from modules.screener.engine import _filter_stock, analyze_stock

    payload = json.load(sys.stdin)
    criteria = payload["criteria"]
    results = []
    failures = []
    for stock in payload["stocks"]:
        ts_code = stock["code"]
        try:
            rows = daily_rows(ts_code, stock["bars"])
            if len(rows) < 120:
                raise ValueError(f"有效日K不足120根：{len(rows)}")
            klines = dict_to_daily(rows)
            score = analyze_stock(ts_code, klines=klines)
            matched = _filter_stock((ts_code, klines, score), criteria)
            results.append({
                "tsCode": ts_code,
                "name": stock["name"] or ts_code,
                "matched": matched,
                "score": score.score,
                "b1Score": score.b1_score,
                "trendScore": score.trend_score,
                "volumeScore": score.volume_score,
                "riskScore": score.risk_score,
                "rating": score.rating,
                "reasons": score.reasons,
                "warnings": score.warnings,
                "dataDate": rows[-1]["trade_date"],
                "barsCount": len(rows),
            })
        except Exception as error:
            failures.append({"tsCode": ts_code, "name": stock["name"], "error": str(error)})

    results.sort(key=lambda item: (not item["matched"], -item["score"], item["tsCode"]))
    print(json.dumps({
        "engine": "zettaranc-skill modules.screener.engine",
        "criteria": criteria,
        "scanned": len(results),
        "matched": sum(1 for item in results if item["matched"]),
        "results": results,
        "failures": failures,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
