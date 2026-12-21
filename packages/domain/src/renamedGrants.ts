import type { Grant, Permission, Principal } from "./grants.ts";

export type RenameRefusal = {
  readonly grantId: string;
  readonly message: string;
};

export type RenamePlan =
  | {
      readonly grants: ReadonlyArray<Grant>;
      readonly created: ReadonlyArray<Grant>;
    }
  | { readonly refused: RenameRefusal };

const folders = (path: string) => {
  const parts = path.split("/");

  return parts.map((_, index) => `${parts.slice(0, parts.length - index).join("/")}/`);
};

const under = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const naming = (grants: ReadonlyArray<Grant>, pattern: string) =>
  grants.filter((grant) => grant.pattern === pattern);

const samePrincipals = (left: ReadonlyArray<Principal>, right: ReadonlyArray<Principal>) =>
  JSON.stringify(left) === JSON.stringify(right);

const samePermissions = (left: ReadonlyArray<Permission>, right: ReadonlyArray<Permission>) =>
  left.length === right.length && left.every((permission) => right.includes(permission));

const sameGrant = (left: Grant, right: Grant) =>
  samePrincipals(left.principals, right.principals) &&
  samePermissions(left.permissions, right.permissions);

const sameLines = (left: ReadonlyArray<Grant>, right: ReadonlyArray<Grant>) =>
  left.length === right.length &&
  left.every((grant) => right.some((other) => sameGrant(grant, other)));

const namesEveryone = (grants: ReadonlyArray<Grant>) =>
  grants.some((grant) => grant.principals.some((principal) => principal._tag === "Everyone"));

/**
 * What a channel's rename has to do to a board's grants so the channel keeps
 * its access. A private channel stays private, and a channel that leaves a
 * folder keeps what the folder's grants gave it. Grants name paths, so the
 * lines that decided the channel are written at the new path.
 */
export const renamedGrants = (input: {
  readonly grants: ReadonlyArray<Grant>;
  readonly from: string;
  readonly to: string;
  readonly under: { readonly from: boolean; readonly to: boolean };
  readonly nextGrant: number;
}): RenamePlan => {
  const { grants, from, to } = input;

  if (from === to) return { grants, created: [] };

  const left = folders(from).filter(
    (pattern) => !under(to, pattern.slice(0, -1)) && naming(grants, pattern).length > 0,
  );

  const nearest = left[0];
  const farther = left[1];

  if (nearest !== undefined && farther !== undefined && !namesEveryone(naming(grants, nearest))) {
    const grant = naming(grants, farther)[0];

    return {
      refused: {
        grantId: grant?.grantId ?? naming(grants, nearest)[0]?.grantId ?? "",
        message: `grant ${grant?.grantId ?? ""} names ${farther}, and ${nearest} already decides ${from}: take the ${farther} line out, or rename to a path that stays under it`,
      },
    };
  }

  const exact = naming(grants, from);
  const subtree = nearest === undefined ? [] : naming(grants, nearest);

  if (exact.length === 0 && subtree.length === 0) return { grants, created: [] };

  const there = naming(grants, to);

  if (there.length > 0 && !(exact.length > 0 && sameLines(exact, there))) {
    const grant = there[0];

    return {
      refused: {
        grantId: grant?.grantId ?? "",
        message: `grant ${grant?.grantId ?? ""} already names ${to} with other lines: take that line out, or rename to another path`,
      },
    };
  }

  const slot = `${to}/`;
  const deciding = folders(to).find((pattern) => naming(grants, pattern).length > 0);

  const carried =
    nearest !== undefined &&
    !(deciding !== undefined && sameLines(subtree, naming(grants, deciding)));

  if (carried && naming(grants, slot).length > 0) {
    const grant = naming(grants, slot)[0];

    return {
      refused: {
        grantId: grant?.grantId ?? "",
        message: `grant ${grant?.grantId ?? ""} already names ${slot}: take that line out, or rename to another path`,
      },
    };
  }

  if (carried && input.under.to) {
    const grant = subtree[0];

    return {
      refused: {
        grantId: grant?.grantId ?? "",
        message: `grant ${grant?.grantId ?? ""} would land at ${slot}, where a channel already is: rename to a path with no channel under it`,
      },
    };
  }

  const moved = new Map<string, string>();
  const dropped = new Set<string>();
  const created: Grant[] = [];
  let nextId = input.nextGrant;

  if (there.length === 0) {
    for (const grant of exact) moved.set(grant.grantId, to);
  } else {
    for (const grant of exact) dropped.add(grant.grantId);
  }

  if (carried && nearest !== undefined) {
    if (nearest === `${from}/` && !input.under.from) {
      for (const grant of subtree) moved.set(grant.grantId, slot);
    } else {
      for (const grant of subtree) {
        created.push({
          grantId: `g${nextId}`,
          principals: [...grant.principals],
          pattern: slot,
          permissions: [...grant.permissions],
        });
        nextId += 1;
      }
    }
  }

  const next = grants
    .filter((grant) => !dropped.has(grant.grantId))
    .map((grant) => {
      const pattern = moved.get(grant.grantId);

      return pattern === undefined ? grant : { ...grant, pattern };
    });

  return { grants: next, created };
};
