import sys
import os

# Add the parent tools directory to path so we can import the analysis script
sys.path.insert(0, os.path.dirname(__file__) + '/../..')
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

from tools.xauusd_smart_money import (
    fetch_real_xauusd,
    analyze_market_structure,
    find_liquidity_zones,
    identify_order_blocks,
)

from flask import Flask, jsonify, render_template, request

app = Flask(__name__)


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/analyze", methods=["POST"])
def analyze():
    """Run the XAU/USD smart money concepts analysis and return results."""
    try:
        # Fetch real XAU/USD data
        df = fetch_real_xauusd(symbol="GC=F", interval="1h", period="1mo")
        print(f"Loaded {len(df)} rows of XAU/USD data from Yahoo Finance (GC=F)")

        # 1. Market structure
        structure = analyze_market_structure(df)

        # 2. Liquidity zones
        liquidity = find_liquidity_zones(df, structure["swing_highs_lows"])

        # 3. Order blocks
        ob = identify_order_blocks(df, structure["swing_highs_lows"])

        # Prepare results for JSON response
        results = {
            "message": "Analysis completed successfully",
            "data_rows": len(df),
            "market_structure": {
                "swing_highs_lows": structure["swing_highs_lows"].to_dict(orient="records"),
                "bos_choch": structure["bos_choch"].to_dict(orient="records"),
            },
            "liquidity_zones": liquidity["liquidity"].to_dict(orient="records"),
            "order_blocks": ob["order_blocks"].to_dict(orient="records"),
        }
        return jsonify(results)
    except Exception as e:
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))
    app.run(host="0.0.0.0", port=port)