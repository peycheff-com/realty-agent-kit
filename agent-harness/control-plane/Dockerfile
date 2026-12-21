FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY control-plane/server.mjs control-plane/approvals.mjs control-plane/opt-out.mjs ./
COPY radar/monid_radar.py ./radar/monid_radar.py
COPY media/fframes_teardown.mjs ./media/fframes_teardown.mjs

# Holds the opt-out list, the daily count and the cooldowns across restarts.
RUN mkdir -p /app/state && chown node:node /app/state

USER node
EXPOSE 8787

HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
