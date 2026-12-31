-- ============================================================================
-- Diagnostic année 2026-2027 : les "140 élèves affichés" sont des lignes
-- T_student.schoolYear = '2026-2027' en DB, polluées par l'ancien bug
-- `updateStudent` (bascule silencieuse vers l'année courante au changement de
-- classe, corrigée par la garde newYearEmptyGuard : année porteuse conservée
-- sans schoolYear explicite). PAS un auto-remplissage (cloneYearConfigs ne
-- copie jamais StudentEntity — sanctuaire FORBIDDEN_CLONE_ENTITIES).
-- Base : database.db (better-sqlite3). Lecture seule sauf §4 (confirm requise).
-- ============================================================================

-- 1) Répartition des élèves par année (le "140" doit apparaître ici)
SELECT schoolYear, isNew, COUNT(*) AS n
FROM T_student
WHERE deleted_at IS NULL
GROUP BY schoolYear, isNew
ORDER BY schoolYear, isNew;

-- 2) Bascules suspectes : créés AVANT 2026-2027 mais porteurs de 2026-2027
-- (un update a réécrit schoolYear sans réinscription manuelle)
SELECT id, firstname, lastname, matricule, schoolYear, isNew,
       created_at, updated_at
FROM T_student
WHERE deleted_at IS NULL
  AND schoolYear = '2026-2027'
  AND date(created_at) < date('2026-09-01')
ORDER BY updated_at DESC;

-- 3) Compteurs dashboard attendus (strict par année, cf. DashboardService)
-- 3a) Élèves (StudentService.getTotalStudents : IN canon+civil, jamais global)
SELECT COUNT(*) AS totalStudents_2026_2027
FROM T_student
WHERE deleted_at IS NULL AND schoolYear IN ('2026-2027', '2026');
-- 3b) Profs (DashboardService.getTotalProfessors : DISTINCT via affectations STRICT)
SELECT COUNT(DISTINCT p.id) AS totalProfessors_2026_2027
FROM professors p
INNER JOIN teaching_assignment t ON t.professorId = p.id
WHERE t.schoolYear IN ('2026-2027', '2026') AND t.deleted_at IS NULL;
-- 3c) Affectations legacy sans année (doit être 0 après migration 182 ; sinon
--     ces profs sont invisibles du dashboard quelle que soit l'année)
SELECT COUNT(*) AS teaching_sans_annee
FROM teaching_assignment
WHERE (schoolYear IS NULL OR TRIM(schoolYear) = '') AND deleted_at IS NULL;
-- 3d) Paies / absences dérivées (mois de paie YYYY-MM / date planning → canon)
SELECT month, COUNT(*) AS n FROM professor_payments GROUP BY month ORDER BY month;
SELECT date("date", 'start of day') AS jour, type, COUNT(*) AS n
FROM absences
WHERE date("date") >= date('now', '-3 months')
GROUP BY jour, type ORDER BY jour DESC LIMIT 50;

-- 4) NETTOYAGE (NE RIEN EXÉCUTER SANS CONFIRM — identification d'abord)
-- Suspects = porteurs 2026-2027, NON-nouveaux, SANS frais de réinscription
-- 2026-2027 (payments.paymentType='reinscription'), et avec trace audit
-- `update` (bascule) plutôt que `create`/`reEnroll` manuel.
SELECT s.id, s.firstname, s.lastname, s.matricule, s.schoolYear, s.isNew,
       s.created_at, s.updated_at
FROM T_student s
LEFT JOIN payments pay
  ON pay.studentId = s.id
 AND pay.schoolYear IN ('2026-2027', '2026')
 AND pay.paymentType = 'reinscription'
 AND pay.deleted_at IS NULL
WHERE s.deleted_at IS NULL
  AND s.schoolYear = '2026-2027'
  AND s.isNew = 0
  AND pay.id IS NULL
ORDER BY s.updated_at DESC;

-- Traces audit des bascules (avant/après) pour corroborer :
SELECT id, action, targetId, summary, createdAt
FROM audit_log
WHERE targetEntity = 'Student' AND action = 'update'
ORDER BY id DESC LIMIT 100;

-- Après confirm explicite UNIQUEMENT : remettre les suspectés sur 2025-2026.
-- (Backup préalable obligatoire : voir LocalBackupService / db-backup.)
-- UPDATE T_student
-- SET schoolYear = '2025-2026', updated_at = CURRENT_TIMESTAMP
-- WHERE id IN (<ids validés du SELECT §4>)
--   AND schoolYear = '2026-2027';
