## What you need
- Image: `otel/opentelemetry-collector-contrib:0.161.0` (the contrib build, not core)
- One `otel-collector-config.yaml` (`claude-code/`, `copilot/` or `joint/`) and `container-app.yaml` (next to this file)
- An Application Insights resource (connection string)
- Two random secrets, generated once: `openssl rand -hex 32`
  - `INGEST_TOKEN`: clients send it as `Authorization=Bearer <token>` (set in the managed settings)
  - `SALT`: stays on the collector only

## Deploy
```bash
RG=rg-telemetry; LOC=westeurope
az extension add -n containerapp -y
az provider register -n Microsoft.App --wait
az containerapp env create -n cae-telemetry -g $RG -l $LOC   # can sit in "Waiting" for a long time; the app below can be created anyway

az containerapp create -n ca-telemetry-collector -g $RG --yaml container-app.yaml
```

`container-app.yaml` (next to this file) holds everything: image, args, ingress on 4318, the three secrets and the config mounted at `/etc/otelcol`. Fill the `<...>` placeholders first. Config and args can't be set with plain CLI flags, which is why it's YAML.

## Check
```bash
URL=$(az containerapp show -n ca-telemetry-collector -g $RG --query properties.configuration.ingress.fqdn -o tsv)
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://$URL/v1/logs -H "Content-Type: application/json" -d '{}'                                   # expect 401
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://$URL/v1/logs -H "Content-Type: application/json" -H "Authorization: Bearer $INGEST_TOKEN" -d '{}'  # expect 200
```

## Notes
- Keep min = max = 1 replica for now.
- Changing only a secret (including the config) doesn't create a new revision. After editing, restart: `az containerapp revision restart -n ca-telemetry-collector -g $RG --revision <active revision name>`.
