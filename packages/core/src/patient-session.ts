import { readClinical } from "./clinical";
import { UpstreamError } from "./errors";
import { PORTAL_ORIGIN, type MeuhedetTransport } from "./transport";

export interface AccountMemberId { id: string; idType: number; }
export interface PatientBinding {
  owner: AccountMemberId;
  member: AccountMemberId;
  selector?: string;
}
interface Member extends AccountMemberId { name?: string; selector?: string; }
interface PatientProfile extends PatientBinding { name: string; }
const mismatch = () => new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");

function member(value: unknown): Member {
  if (!value || typeof value !== "object") throw mismatch();
  const { Id, IdType, FullName, Guid } = value as Record<string, unknown>;
  if (typeof Id !== "string" || !Id || Id.length > 120 || typeof IdType !== "number" || !Number.isInteger(IdType))
    throw mismatch();
  const name = typeof FullName === "string" ? FullName.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 160) : undefined;
  const selector = typeof Guid === "string" && /^[\x21-\x7e]{0,512}$/.test(Guid.trim()) ? Guid.trim() : undefined;
  return { id: Id, idType: IdType, name, selector };
}

function same(a: AccountMemberId, b: AccountMemberId): boolean {
  return a.id === b.id && a.idType === b.idType;
}

async function identity(transport: MeuhedetTransport) {
  const data = await readClinical(transport, new URL("/api/Personal/User?currentNodeId=2327", PORTAL_ORIGIN), {
    redirect: "manual",
  }) as { LoginUser?: unknown; CurrentUser?: unknown; FamilyMembers?: unknown };
  return { owner: member(data.LoginUser), current: member(data.CurrentUser), family: data.FamilyMembers };
}

function delegates(family: unknown): Member[] {
  if (!Array.isArray(family) || family.length > 100) return [];
  return family.flatMap(value => {
    try {
      const candidate = member(value);
      return candidate.name && candidate.selector ? [candidate] : [];
    } catch { return []; }
  });
}

function memberId({ id, idType }: AccountMemberId): AccountMemberId { return { id, idType }; }

export async function listPatientProfiles(transport: MeuhedetTransport): Promise<PatientProfile[]> {
  const { owner, current, family } = await identity(transport);
  if (!same(owner, current)) throw mismatch();
  const primary = memberId(owner);
  const candidates = delegates(family).filter(candidate => !same(candidate, owner));
  return [
    { owner: primary, member: primary, name: current.name ?? owner.name ?? "Account owner" },
    ...candidates.filter(candidate => candidates.filter(other => same(candidate, other)).length === 1)
      .map(candidate => ({ owner: primary, member: memberId(candidate), selector: candidate.selector, name: candidate.name! })),
  ];
}

export async function readPatientIdentity(transport: MeuhedetTransport): Promise<Member> {
  const { owner, current, family } = await identity(transport);
  const expected = transport.patient;
  if (!expected) {
    if (!same(owner, current)) throw mismatch();
  } else {
    if (!same(owner, expected.owner) || !same(current, expected.member)) throw mismatch();
    if (!same(owner, current) && !delegates(family).some(candidate => same(current, candidate))) throw mismatch();
  }
  return current;
}

export async function readVerifiedPatient(transport: MeuhedetTransport): Promise<AccountMemberId> {
  return memberId(await readPatientIdentity(transport));
}
