# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Adam K. Dean
#
# The runtime of the analysis (pre-registration section 10.4): Node v24.21.0
# from the official image, pinned by its multi-platform index digest, with the
# simulator's dependencies installed from package-lock.json by npm ci. It runs
# the commands that need nothing outside Node, `analyze` among them; the
# replays' helpers (Java, Python, Haskell, Go) are not part of it.
#
#   docker build -t research-sim tools/research-sim
#   docker run --rm -e RESEARCH_SIM_HOME=/data -v <sim home>:/data research-sim \
#     analyze --network <name> --study <run-id> --split <split> --out /data/<dir>
FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

WORKDIR /opt/research-sim
# The postinstall step (scripts/patch-helios.mjs) imports from src/, so the
# sources go in before npm ci.
COPY package.json package-lock.json ./
COPY scripts scripts
COPY src src
COPY sql sql
COPY data data
RUN npm ci --omit=dev && npm cache clean --force

ENTRYPOINT ["node", "src/cli.mjs"]
