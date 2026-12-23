# Optional visit statistics

The default build includes no active counter. To enable it, set `VITE_VISITS=1` during the build. From the repository root run `node server/counter.mjs` with `PIANO_DB` set to an absolute SQLite file outside any served directory. Proxy only POST /api/visit to 127.0.0.1 port 8787. Disable request logging and cookies for that route. Strip incoming X-Country and supply a two-letter country code from a trusted edge if available. Without an edge the country is unknown.

The counter increments hourly totals in SQLite. It keeps separate counts and sums for each metric. Listening fractions are summed across listening intervals and should be divided by opens for a piece. No request body, filename, IP address, visitor ID, or per-visit record is saved by the counter. GPC and DNT disable reporting. The local day number is read only when counting is enabled.
