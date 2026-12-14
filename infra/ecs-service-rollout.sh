#!/usr/bin/env bash
set -euo pipefail

cluster=${1:?Pass the ECS cluster}
service=${2:?Pass the ECS service}
container=${3:?Pass the ECS container name}
image=${4:?Pass the immutable ECR image digest}
port=${5:?Pass the readiness port}
pool=${6:-}
case "$port" in
  3000|3001) ;;
  *) exit 2 ;;
esac
[[ "$image" =~ @sha256:[a-f0-9]{64}$ ]]

definition=$(mktemp)
trap 'rm -f "$definition"' EXIT

service_json=$(aws ecs describe-services --cluster "$cluster" --services "$service")
current=$(jq -er '
  .services[0] | select(
    .deploymentController.type == "ECS" and .desiredCount > 0 and
    .deploymentConfiguration.deploymentCircuitBreaker.enable and
    .deploymentConfiguration.deploymentCircuitBreaker.rollback
  ) | .taskDefinition
' <<<"$service_json")

aws ecs describe-task-definition --task-definition "$current" |
  jq -e --arg container "$container" --arg image "$image" --arg port "$port" --arg pool "$pool" '
    .taskDefinition
    | select(any(.containerDefinitions[]; .name == $container and .essential == true))
    | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy, .deregisteredAt)
    | (.containerDefinitions[] | select(.name == $container)) |= (
        .image = $image
        | .healthCheck = {
          command: ["CMD", "node", "-e", ("fetch(\u0027http://127.0.0.1:" + $port + "/api/health\u0027,{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))")],
          interval: 15, timeout: 5, retries: 3, startPeriod: 30
        }
        | if $pool != "" then
            .environment = ([.environment[]? | select(.name != "WORKER_POOL")] + [{name:"WORKER_POOL",value:$pool}])
          else . end
      )
  ' >"$definition"
revision=$(aws ecs register-task-definition --cli-input-json "file://$definition" --query 'taskDefinition.taskDefinitionArn' --output text)
aws ecs update-service --cluster "$cluster" --service "$service" --task-definition "$revision" --query 'service.serviceName' --output text
aws ecs wait services-stable --cluster "$cluster" --services "$service"
aws ecs describe-services --cluster "$cluster" --services "$service" |
  jq -e --arg revision "$revision" 'any(.services[0].deployments[]; .status == "PRIMARY" and .taskDefinition == $revision and .rolloutState == "COMPLETED")'
