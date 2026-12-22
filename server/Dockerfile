# Multi-user RedString FRM Case Router container.
# Build from repository root: docker build -f server/Dockerfile -t redstring-frm-router .
FROM python:3.13-slim

WORKDIR /app

COPY server/requirements.txt /app/server/requirements.txt
RUN pip install --no-cache-dir -r /app/server/requirements.txt

COPY scripts/ /app/scripts/
COPY server/ /app/server/

ENV REDSTRING_DATA_ROOT=/data/frm
ENV REDSTRING_SCRIPTS_DIR=/app/scripts
ENV PYTHONUNBUFFERED=1

EXPOSE 8000
CMD ["uvicorn", "server.router:app", "--host", "0.0.0.0", "--port", "8000"]
