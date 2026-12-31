# Règle de clôture des années scolaires

## États

| État (badge `État`, YearRepartitionView) | Condition | Écriture |
|---|---|---|
| **En cours** | `status` ouvert ET `today ∈ [start, end]` | Autorisée |
| **Passée ouverte** | `status` ouvert ET `end < today` (jamais clôturée) | **Autorisée + avertissement** (règle choisie) |
| **À venir** | `status` ouvert ET `start > today` | Autorisée |
| **Active (sans périodes)** | `status` ouvert, périodes vides/malformées | Autorisée (tolérance backend) |
| **Clôturée** | `status === 'closed'` (clôture explicite) | **Refusée (`YEAR_CLOSED`)** |

Année en cours ssi `today ∈ [start, end]` — seul le `status` fait foi pour le refus
d'écriture (`yearGuard.requireYearWritable`), jamais la position temporelle.

## Règle choisie : passée non clôturée = autorisée + warning

Les années passées (`end < today`) **sans action de clôture restent inscriptibles**.
Le frontend affiche un avertissement au lieu de bloquer :
- badge « Passée ouverte » (warning) + tooltip sur la ligne,
- bannière « Année(s) passée(s) non clôturée(s) — pensez à clôturer »,
- helper `isPastOpenYear()` / `pastOpenWarningMessage()` (`src/composables/useYearGuard.ts`),
- état calculé par `yearTemporalState()` (`src/utils/schoolYear.ts`).

Motif : éviter de figer des saisies tardives (notes, régularisations) par surprise ;
la clôture reste un acte explicite et traçé.

## Actions (admin uniquement, `yearRepartition:*` = `ADMIN_ONLY`)

- **Clôturer** : `yearRepartition:close` (fallback `year:close`) + confirm UI.
  `status = closed`, `isCurrent = false`, `closedAt = now`. Le scope (niveau)
  bascule en lecture seule ; sans aucune année ouverte, le verrou devient global.
  Irréversible sans admin.
- **Rouvrir** : `yearRepartition:reopen` (fallback `year:reopen`) + confirm UI
  mentionnant le traçage. `status = active`, `closedAt = null`.
- Les deux sont auditées `status_change` (`electron/events.ts`).
- **Définir (courante)** : `yearRepartition:setCurrent` — refuse `YEAR_CLOSED`
  (année clôturée) et `YEAR_OUT_OF_RANGE` (`today ∉ [start, end]`).

## Refus d'écriture

- Backend : `requireYearWritable` (`electron/backend/lib/yearGuard.ts`) → `YEAR_CLOSED`
  si cible `closed` (sauf admin + `_forceYearWrite`, audité) ; `update`/`delete`
  d'année clôturée → `YEAR_CLOSED` (`yearService.ts`).
- Frontend : `ReEnrollmentView` verrouille la cible clôturée (`writeLocked`) et
  convertit tout refus en `YEAR_CLOSED` + toast « Année clôturée — écriture
  interdite (lecture seule). » (`handleYearClosedError`). `DashboardView` est
  lecture seule (stats) : aucun refus d'écriture à porter.
- `YearRepartitionView` désactive Modifier/Supprimer/Définir sur les lignes clôturées.

## Filtre par état

`YearRepartitionView` : select « État » (Tous / En cours / Passée ouverte /
Clôturée / À venir / Active sans périodes), combiné avec l'onglet niveau.

## Tests

- Backend `electron/backend/services/__tests__/yearPastOpen.spec.ts` :
  close → écritures refusées, reopen → autorisées, passée non clôturée → autorisée.
- Frontend `src/views/file/__tests__/YearRepartitionView.state.spec.ts` :
  badges d'état + filtre par état + bannière passée ouverte.
- Socle existant : `yearCloseRobust.spec.ts`, `yearGuard.spec.ts`,
  `YearRepartitionView.closed.spec.ts`.
