#!/usr/bin/env bash
set -euo pipefail

kind=${1:?Pass web or worker}
image=${2:?Pass a locally built image tag}
case "$kind" in
  web|worker) ;;
  *) exit 2 ;;
esac

container="notebook-phase8-$kind-$$"
container_id=$(docker create --name "$container" --network notebook-studio_default \
  --env NODE_ENV=production \
  --env APP_URL=http://localhost:3000 --env BETTER_AUTH_URL=http://localhost:3000 \
  --env "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" \
  --env "CACHE_DELIMITER_SECRET=$(openssl rand -hex 32)" \
  --env DATABASE_URL=postgresql://app_user:app_dev_password@postgres:5432/notebook_studio \
  --env AUTH_DATABASE_URL=postgresql://auth_runtime:auth_dev_password@postgres:5432/notebook_studio \
  --env REDIS_URL=redis://redis:6379/15 \
  --env S3_BUCKET=notebook-studio-dev --env S3_ACCESS_KEY_ID=minioadmin \
  --env S3_SECRET_ACCESS_KEY=minioadmin --env S3_ENDPOINT=http://minio:9000 \
  --env CLAMAV_HOST=clamav --env SSRF_EGRESS_PROXY_URL=http://smokescreen:4750 \
  --env GUARDRAIL_PROVIDER=model_armor --env MODEL_ARMOR_URL=https://example.invalid \
  --env MODEL_ARMOR_ACCESS_TOKEN=fixture-only "$image")
trap 'docker rm -f "$container_id" >/dev/null' EXIT
docker start "$container_id" >/dev/null

for ((attempt=0; attempt<30; attempt++)); do
  status=$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$container_id")
  if [[ "$status" == "running healthy" ]]; then
    docker exec "$container_id" node -e 'process.exit(process.getuid() === 0 ? 1 : 0)'
    if [[ "$kind" == worker ]]; then
      docker exec "$container_id" ffmpeg -version | sed -n '1p'
      docker exec "$container_id" node --input-type=module -e 'const {loadGoldenDataset}=await import("./apps/worker/dist/queues/grounding.js"); const dataset=await loadGoldenDataset(); console.log(dataset.version)'
    else
      docker exec "$container_id" node -e 'fetch("http://127.0.0.1:3000/pdf-assets/pdf.worker.min.mjs",{method:"HEAD"}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'
    fi
    printf '%s is healthy and runs as a non-root user\n' "$image"
    exit 0
  fi
  if [[ "$status" != running* ]]; then break; fi
  sleep 3
done

docker logs "$container_id"
exit 1
