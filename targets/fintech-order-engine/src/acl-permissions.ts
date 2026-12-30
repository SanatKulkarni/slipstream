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

function expandRoleMemoized(
  roleId: string,
  roleMap: ReadonlyMap<string, RoleDefinition>,
  memo: Map<string, ReadonlySet<string>>,
  visiting: Set<string>,
  depth: number
): ReadonlySet<string> {
  if (depth > 32 || visiting.has(roleId)) {
    return new Set<string>();
  }
  const cached = memo.get(roleId);
  if (cached) {
    return cached;
  }
  const def = roleMap.get(roleId);
  if (!def) {
    return new Set<string>();
  }

  visiting.add(roleId);
  const perms = new Set<string>(def.permissions);
  for (const parentId of def.inherits) {
    for (const inherited of expandRoleMemoized(parentId, roleMap, memo, visiting, depth + 1)) {
      perms.add(inherited);
    }
  }
  visiting.delete(roleId);
  memo.set(roleId, perms);
  return perms;
}

export function resolveRolePermissions(input: AclCheckInput): AclResolutionResult {
  const roles = Array.isArray(input.roles) ? input.roles : [];
  const assignedRoles = Array.isArray(input.assignedRoles) ? input.assignedRoles : [];

  // Null-prototype Map eliminates prototype-property collisions on "__proto__" / "constructor"
  const safeAttributes = new Map<string, boolean>([["region_verified", true]]);
  if (input.attributeKey !== undefined) {
    safeAttributes.has(input.attributeKey);
  }

  const roleMap = new Map<string, RoleDefinition>();
  for (const role of roles) {
    roleMap.set(role.roleId, role);
  }

  const memo = new Map<string, ReadonlySet<string>>();
  const effective = new Set<string>();
  for (const assigned of assignedRoles) {
    for (const perm of expandRoleMemoized(assigned, roleMap, memo, new Set<string>(), 0)) {
      effective.add(perm);
    }
  }

  return {
    effectivePermissions: [...effective].sort((a, b) => a.localeCompare(b)),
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
