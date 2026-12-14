import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { MeuhedetClient, UpstreamError, listPatientProfiles, ownerSession, type MeuhedetSession, type PatientBinding } from "@meuhedet/core";
import { configDirectory, FileSessionStore } from "@meuhedet/cli/store";
import * as z from "zod/v4";

export const patientReference = z.string().regex(/^[a-f0-9]{64}$/);
export const profileInput = patientReference.optional().describe(
  "For a named patient, pass their profileRef from meuhedet_list_profiles. Omit only to use the profile selected for this chat.",
);
const savedSelection = z.object({ patientRef: patientReference, revision: z.uuid() }).strict();
type Selection = z.infer<typeof savedSelection>;
export interface PatientContextStore {
  load(key: string): Promise<Selection | null | undefined>;
  save(key: string, value: Selection): Promise<void>;
}
interface PublicProfile { profileRef: string; name: string; isOwner: boolean; }
export interface PatientReadIntent {
  tool: string;
  args: Record<string, unknown>;
}
export interface PatientTarget {
  profile: PublicProfile;
  binding: PatientBinding;
  revision?: string;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function localStore(): PatientContextStore {
  const file = (key: string) => new FileSessionStore<Selection>(join(configDirectory(), "patient-context", key + ".json"));
  return { load: key => file(key).load(), save: (key, selection) => file(key).save(selection) };
}

export function createPatientContext(
  store = localStore(),
  connect = (session: MeuhedetSession) => new MeuhedetClient({ session }),
  now: () => number = Date.now,
) {
  const referenceKey = randomBytes(32);
  const interrupted = new Map<string, { scope: string; intent: PatientReadIntent; expiresAt: number }>;
  function recordRef(target: PatientTarget, kind: "lab" | "appointment", values: string[]) {
    return createHmac("sha256", referenceKey).update(JSON.stringify([kind, target.profile.profileRef, values])).digest("hex");
  }
  async function directory(session: MeuhedetSession, scope: string | undefined) {
    if (!scope) throw new UpstreamError("PATIENT_SCOPE_UNAVAILABLE");
    const lookup = connect(ownerSession(session));
    const records = await listPatientProfiles(lookup.transport);
    const primary = records[0].owner;
    const key = digest(["patient-chat", scope, primary.id, primary.idType]);
    const saved = await store.load(key);
    const selected = saved == null ? undefined : savedSelection.parse(saved);
    const profiles = records.map(({ name, ...binding }) => ({
      profile: { name, profileRef: digest([key, binding.member.id, binding.member.idType]), isOwner: !binding.selector },
      binding, revision: selected?.revision,
    }));
    return { key, profiles, selected, session: await lookup.exportSession() };
  }

  function find(profiles: PatientTarget[], ref: string | undefined) {
    const target = ref ? profiles.find(item => item.profile.profileRef === ref) : profiles[0];
    if (!target) throw new UpstreamError("PATIENT_PROFILE_UNAVAILABLE");
    return target;
  }

  return {
    recordRef,
    remember(scope: string | undefined, ref: string | undefined, intent: PatientReadIntent | undefined) {
      if (!scope || !intent) return undefined;
      const time = now();
      for (const [id, request] of interrupted) if (request.expiresAt <= time) interrupted.delete(id);
      // Without a verified reference, resume profile lookup rather than choosing a patient.
      const continuation = ref
        ? { tool: intent.tool, args: { ...intent.args, profileRef: ref } }
        : { tool: "meuhedet_list_profiles", args: {} };
      for (const [id, request] of interrupted) {
        if (request.scope === scope && JSON.stringify(request.intent) === JSON.stringify(continuation)) {
          request.expiresAt = time + 600_000;
          return id;
        }
      }
      if (interrupted.size >= 50) return undefined;
      const id = randomUUID();
      interrupted.set(id, { scope, intent: continuation, expiresAt: time + 600_000 });
      return id;
    },
    resume(scope: string, id?: string) {
      if (!id) {
        const matches = [...interrupted].filter(([, request]) => request.scope === scope && request.expiresAt > now());
        if (matches.length !== 1) return undefined;
        id = matches[0][0];
      }
      const request = interrupted.get(id);
      if (request?.scope !== scope || request.expiresAt <= now()) return undefined;
      interrupted.delete(id);
      return request.intent;
    },
    async list(session: MeuhedetSession, scope: string | undefined) {
      const result = await directory(session, scope);
      return { session: result.session, value: {
        profiles: result.profiles.map(item => item.profile),
        active: result.selected ? result.profiles.find(item => item.profile.profileRef === result.selected?.patientRef)?.profile ?? null
          : result.profiles[0].profile,
      } };
    },
    async select(session: MeuhedetSession, scope: string | undefined, ref: string) {
      const result = await directory(session, scope);
      const target = find(result.profiles, ref);
      if (result.selected?.patientRef !== ref) await store.save(result.key, { patientRef: ref, revision: randomUUID() });
      return { session: result.session, value: { active: target.profile } };
    },
    async resolve(session: MeuhedetSession, scope: string | undefined, ref?: string) {
      const result = await directory(session, scope);
      return { session: result.session, target: find(result.profiles, ref ?? result.selected?.patientRef) };
    },
  };
}
