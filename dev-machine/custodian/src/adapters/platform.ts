import { PortRefusal } from "../ports.ts";
import { PlatformTaskCustody } from "./platform-custody.ts";
import { PlatformHttp } from "./platform-http.ts";
import { platformComposition, platformEntitlement, type OfferingScope } from "./platform-readback.ts";
import type { PlatformPorts } from "./unwired.ts";

type PlatformConfig = OfferingScope & { url: string; apiSecret: string; compositionPackage: string };

export function platformConfig(env: NodeJS.ProcessEnv): PlatformConfig {
  function required(key: string): string {
    const value = env[key];
    if (!value?.trim()) throw new PortRefusal("platform-config-absent:" + key);
    return value;
  }

  const witnessHorizonSeconds = Number(required("CUSTODIAN_WITNESS_HORIZON_SECONDS"));
  if (!Number.isSafeInteger(witnessHorizonSeconds) || witnessHorizonSeconds <= 0) {
    throw new PortRefusal("witness-horizon-invalid");
  }
  return {
    url: required("CUSTODIAN_PLATFORM_URL"),
    apiSecret: required("CUSTODIAN_PLATFORM_API_SECRET"),
    organizationId: required("CUSTODIAN_ORGANIZATION_ID"),
    componentName: required("CUSTODIAN_OFFERING_COMPONENT"),
    projectName: required("CUSTODIAN_ANCHOR_PROJECT"),
    projectId: required("CUSTODIAN_ANCHOR_PROJECT_ID"),
    compositionPackage: required("CUSTODIAN_COMPOSITION_PACKAGE"),
    witnessHorizonSeconds,
  };
}

export function createPlatformPorts(config: PlatformConfig): PlatformPorts {
  const http = new PlatformHttp(config.url, config.apiSecret);
  const { reader, withdrawalEvidence } = platformEntitlement(http, config);
  return {
    entitlement: reader,
    composition: platformComposition(http, config.compositionPackage),
    tasks: new PlatformTaskCustody(http, config.organizationId, withdrawalEvidence),
    acts: {
      async pending() { throw new PortRefusal("member-act-surface-absent"); },
      async acknowledge() { throw new PortRefusal("member-act-surface-absent"); },
    },
    runAddresses: { async laneAddress() { throw new PortRefusal("run-address-surface-absent"); } },
    custody: { async retireSignals() { throw new PortRefusal("custody-withdrawal-surface-absent"); } },
    presence: { async publish() { throw new PortRefusal("presence-surface-absent"); } },
    pairing: { async deliver() { throw new PortRefusal("pairing-delivery-surface-absent"); } },
    usage: { async attest() { throw new PortRefusal("attestation-surface-absent"); } },
  };
}
