/**
 * @vitest-environment node
 *
 * Garde SEV1 mr#students — interdit les relations TypeORM en forme string.
 *
 * Cause : @OneToMany("StudentEntity","parent") + `import type` (type-only,
 * effacé à la compilation) => metadata sans cible réelle. Après minify du
 * main (noms de classes manglés), TypeORM échoue au boot :
 * "Entity metadata for mr#students".
 *
 * Fix verrouillé ici :
 * - parents.ts : `import { StudentEntity }` (valeur) + closures lazy
 *   @OneToMany(() => StudentEntity, (s) => s.parent) (cf. grade.ts:69).
 * - students.ts : @ManyToOne(() => ParentEntity, (p) => p.students, {...})
 *   avec @JoinColumn parentId gardé.
 * - vite.config.ts (main seul) : minify:false + esbuild.keepNames:true,
 *   renderer intact.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ENTITIES_DIR = path.join(__dirname, '..', 'entities');
const STRING_REL = /(OneToMany|ManyToOne|OneToOne|ManyToMany)\(\s*["']/;

function readEntity(f: string): string {
  return fs.readFileSync(path.join(ENTITIES_DIR, f), 'utf8');
}

describe('SEV1 mr#students : aucune relation string', () => {
  it('0 string-relation dans electron/backend/entities/*.ts', () => {
    const files = fs.readdirSync(ENTITIES_DIR).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) => STRING_REL.test(readEntity(f)));
    expect(offenders, `string-relations interdites : ${offenders.join(', ')}`).toEqual([]);
  });

  it('parents.ts : import valeur + closure lazy bidirectionnelle', () => {
    const src = readEntity('parents.ts');
    expect(src).toMatch(/import\s*\{\s*StudentEntity\s*\}\s*from\s*["']\.\/students["']/);
    expect(src).not.toMatch(/import\s+type\s*\{[^}]*StudentEntity/);
    expect(src).toMatch(/@OneToMany\(\(\)\s*=>\s*StudentEntity\s*,\s*\(s\)\s*=>\s*s\.parent\s*\)/);
  });

  it('students.ts : ManyToOne inverse p.students + JoinColumn parentId gardé', () => {
    const src = readEntity('students.ts');
    expect(src).toMatch(/@ManyToOne\(\(\)\s*=>\s*ParentEntity\s*,\s*\(p\)\s*=>\s*p\.students/);
    expect(src).toMatch(/@JoinColumn\(\{\s*name:\s*["']parentId["']\s*\}\)/);
    expect(src).toMatch(/@RelationId\(/);
  });

  it('vite.config.ts : main seul minify:false + keepNames:true (renderer intact)', () => {
    const cfg = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'vite.config.ts'), 'utf8');
    expect(cfg).toMatch(/minify\s*:\s*false/);
    expect(cfg).toMatch(/keepNames\s*:\s*true/);
  });
});
