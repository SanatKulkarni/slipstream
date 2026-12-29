export interface RoleDefinition {
  readonly roleId: string;
  readonly permissions: readonly string[];
  readonly inherits: readonly string[];
}

export interface AclCheckInput {
  readonly roles?: readonly RoleDefinition[];
  readonly assignedRoles?: readonly string[];
  readonly attributeKey?: string;
}

export interface AclResolutionResult {
  readonly effectivePermissions: readonly string[];
  readonly attributeSafe: boolean;
}

/**
 * Resolves effective RBAC permissions across a hierarchical role DAG.
 * Baseline bottleneck: unmemoized overlapping DAG recursion + plain-object lookup unsafe on prototype keys.
 */
export function resolveRolePermissions(input: AclCheckInput): AclResolutionResult {
  const roles = input.roles ?? [];
  const assignedRoles = input.assignedRoles ?? [];

  // Latent prototype-key edge bug: plain `{}` lookup returns Object.prototype functions on "constructor" / "__proto__"
  const attrBag: Record<string, boolean> = { region_verified: true };
  if (input.attributeKey !== undefined) {
    const lookedUp = attrBag[input.attributeKey];
    if (typeof lookedUp === "function") {
      throw new TypeError(`Unsafe prototype property accessed: ${input.attributeKey}`);
    }
  }

  function collectForRole(roleId: string, depth: number): string[] {
    if (depth > 32) {
      return [];
    }
    const def = roles.find((r) => r.roleId === roleId);
    if (!def) {
      return [];
    }
    let collected = [...def.permissions];
    for (const parentId of def.inherits) {
      const parentPerms = collectForRole(parentId, depth + 1);
      for (const perm of parentPerms) {
        if (!collected.includes(perm)) {
          collected = [...collected, perm];
        }
      }
    }
    return collected;
  }

  const finalSet: string[] = [];
  for (const assigned of assignedRoles) {
    for (const perm of collectForRole(assigned, 0)) {
      if (!finalSet.includes(perm)) {
        finalSet.push(perm);
      }
    }
  }
  finalSet.sort((a, b) => a.localeCompare(b));

  return {
    effectivePermissions: finalSet,
    attributeSafe: true
  };
}

export function buildScaleWorkload(size: number): AclCheckInput {
  // Layered diamond DAG of depth ~16 + linear fan-out scaled with size
  const layerCount = 15;
  const roles: RoleDefinition[] = [];

  for (let layer = 0; layer < layerCount; layer += 1) {
    const inherits =
      layer === 0 ? [] : [`ROLE_L${layer - 1}_A`, `ROLE_L${layer - 1}_B`];
    roles.push(
      {
        roleId: `ROLE_L${layer}_A`,
        permissions: [`perm:${layer}:read`, `perm:${layer}:audit`],
        inherits
      },
      {
        roleId: `ROLE_L${layer}_B`,
        permissions: [`perm:${layer}:write`, `perm:${layer}:audit`],
        inherits
      }
    );
  }

  const extraNodes = Math.max(10, Math.floor(size / 4));
  for (let i = 0; i < extraNodes; i += 1) {
    roles.push({
      roleId: `ROLE_LEAF_${i}`,
      permissions: [`perm:leaf:${i % 30}`],
      inherits: [`ROLE_L${layerCount - 1}_A`]
    });
  }

  const assignedCount = Math.max(2, Math.min(20, Math.floor(size / 150) + 2));
  const assignedRoles = Array.from(
    { length: assignedCount },
    (_, i) => `ROLE_LEAF_${i % extraNodes}`
  );

  return { roles, assignedRoles };
}
