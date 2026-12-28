export default async function handler(req) {
  try {
    const { runSwarm } = await import(
      "https://raw.githubusercontent.com/somalireading-hue/xauusd-analysis-website/main/scripts/swarm-bundle.mjs"
    );

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return new Response(JSON.stringify({ error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" }), {
        status: 500, headers: { "Content-Type": "application/json" },
      });
    }
    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Prefer: "count=exact",
    };

    // Fetch all bars from swarm_m5_bars (paginated, 1000/page)
    const bars = [];
    let offset = 0;
    const pageSize = 1000;
    while (true) {
      const url = `${supabaseUrl}/rest/v1/swarm_m5_bars?select=t,o,h,l,c&order=t.asc&offset=${offset}`;
      const res = await fetch(url, { headers });
      if (!res.ok) {
        return new Response(JSON.stringify({ error: `Fetch failed at offset ${offset}: ${res.status} ${await res.text()}` }), {
          status: 500, headers: { "Content-Type": "application/json" },
        });
      }
      const rows = await res.json();
      if (rows.length === 0) break;
      for (const r of rows) {
        bars.push({ time: r.t, open: r.o, high: r.h, low: r.l, close: r.c });
      }
      offset += rows.length;
      if (rows.length < pageSize) break;
    }

    // Run swarm with reduced Stage 2 grid (fits in edge function timeout)
    const config = {
      stage2TopN: 3,
      stage2Grid: { buffers: [0.5], costs: [0.30, 0.45, 0.60] },
      wfTopN: 20,
    };
    const t0 = Date.now();
    const result = runSwarm(bars, config);
    const elapsed = Date.now() - t0;

    // Insert into swarm_runs (best effort)
    let inserted = false;
    try {
      const insertRes = await fetch(`${supabaseUrl}/rest/v1/swarm_runs`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({
          bars: result.meta.bars,
          first_date: result.meta.firstDate,
          last_date: result.meta.lastDate,
          passing_all: result.meta.passingAll,
          robust: result.meta.robust,
          result_json: result,
        }),
      });
      if (insertRes.ok) inserted = true;
    } catch (e) {
      // best effort
    }

    return new Response(JSON.stringify({ ...result, meta: { ...result.meta, elapsedMs: elapsed, inserted } }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e), stack: e.stack }), {
      status: 500, headers: { "Content-Type": "application/json" },
    });
  }
}
