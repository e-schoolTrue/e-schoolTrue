import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus, { ElMessage } from 'element-plus';
import { createPinia, setActivePinia } from 'pinia';
import YearRepartitionView from '../YearRepartitionView.vue';
import { useUserStore } from '@/stores/userStore';
import { useYearStore } from '@/stores/yearStore';

vi.mock('@/components/schoolYear/YearRepartionForm.vue', () => ({
  default: { template: '<div data-testid="year-form" />' },
}));

const yearDisplayed = {
  id: 1, schoolYear: '2024-2025', periodConfigurations: [],
  isCurrent: true, status: 'active',
};
const yearOther = {
  id: 2, schoolYear: '2025-2026', periodConfigurations: [],
  isCurrent: false, status: 'active',
};

/** Aperçu backend forme réelle `scopeToPreview` (vide mais exploitable). */
const emptyBackendPreview = (schoolYear: string) => ({
  schoolYear,
  configCounts: { payment_configs: 0 },
  dataCounts: { payments: 0, absences: 0, grade_entries: 0, calculated_grades: 0 },
  students: { counts: { origin: 0, inherited: 0 }, originIds: [], inherited: [] },
  professors: { assignmentsC: 0 },
  guards: {},
});

function mountView() {
  return mount(YearRepartitionView, {
    attachTo: document.body,
    global: {
      plugins: [ElementPlus],
      stubs: { Icon: { template: '<span />' } },
    },
  });
}

/** Le dialogue `el-dialog` est téléporté dans body : requêtes DOM natives. */
function dialogEl<T extends Element = Element>(sel: string): T | null {
  return document.body.querySelector<T>(`.delete-dialog ${sel}`);
}

async function openDeleteFor(wrapper: ReturnType<typeof mountView>, label: string) {
  const rows = wrapper.findAll('tbody tr');
  const row = rows.find((r) => r.text().includes(label));
  expect(row, `ligne ${label} présente`).toBeDefined();
  const delBtn = row!.findAll('button').find((b) => b.text().includes('Supprimer'));
  expect(delBtn, 'bouton Supprimer présent').toBeDefined();
  // Garde produit : seule une année CLÔTURÉE est interdite — l'année
  // affichée/active reste supprimable (bouton actif).
  expect((delBtn!.element as HTMLButtonElement).disabled).toBe(false);
  await delBtn!.trigger('click');
  await flushPromises();
  await wrapper.vm.$nextTick();
  await flushPromises();
}

async function fillDoubleConfirmation(wrapper: ReturnType<typeof mountView>, label: string) {
  const boxes = document.body.querySelectorAll<HTMLInputElement>(
    '.delete-dialog .delete-check input[type="checkbox"]',
  );
  expect(boxes.length).toBeGreaterThanOrEqual(1);
  boxes[0].checked = true;
  boxes[0].dispatchEvent(new Event('change', { bubbles: true }));
  const input = dialogEl<HTMLInputElement>('.delete-confirm-input input');
  expect(input, 'champ de confirmation présent').not.toBeNull();
  input!.value = `SUPPRIMER ${label}`;
  input!.dispatchEvent(new Event('input', { bubbles: true }));
  await wrapper.vm.$nextTick();
  await flushPromises();
}

async function clickConfirmDelete(wrapper: ReturnType<typeof mountView>) {
  const btns = [...document.body.querySelectorAll<HTMLButtonElement>(
    '.delete-dialog .el-dialog__footer button',
  )];
  const confirm = btns.find((b) => b.textContent?.includes('Supprimer définitivement'));
  expect(confirm, 'bouton de confirmation présent').toBeDefined();
  expect(confirm!.disabled, 'confirmation active après double opt-in').toBe(false);
  confirm!.click();
  await flushPromises();
  await wrapper.vm.$nextTick();
  await flushPromises();
  await wrapper.vm.$nextTick();
}

describe('YearRepartitionView — suppression de l’année affichée/active', () => {
  let remaining: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    setActivePinia(createPinia());
    useUserStore().setUser({ id: 1, username: 'admin1', displayName: 'Admin', role: 'admin', isActive: true });
    vi.clearAllMocks();
    document.body.innerHTML = '';
    localStorage.clear();
    remaining = [{ ...yearDisplayed }, { ...yearOther }];
    (window as any).ipcRenderer = {
      invoke: vi.fn(async (channel: string, args?: unknown) => {
        if (channel === 'yearRepartition:getAll') {
          return { success: true, data: remaining.map((y) => ({ ...y })) };
        }
        if (channel === 'yearRepartition:preview-delete') {
          const id = (args as { id?: number })?.id;
          const target = remaining.find((y) => y['id'] === id) ?? yearDisplayed;
          return { success: true, data: emptyBackendPreview(String(target['schoolYear'])) };
        }
        if (channel === 'yearRepartition:delete') {
          const raw = args as { id?: number } | number;
          const id = typeof raw === 'number' ? raw : raw?.id;
          remaining = remaining.filter((y) => y['id'] !== id);
          return { success: true, message: 'Année purgée (test)' };
        }
        if (channel === 'year:getCurrent' || channel === 'yearRepartition:getCurrent') {
          return { success: true, data: { ...yearOther } };
        }
        return { success: true, data: null };
      }),
    };
    vi.spyOn(ElMessage, 'error').mockImplementation(() => undefined as never);
    vi.spyOn(ElMessage, 'success').mockImplementation(() => undefined as never);
    vi.spyOn(ElMessage, 'info').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
    delete (window as any).ipcRenderer;
  });

  it('supprime l’année affichée puis rebascule vers la plus récente restante', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();

    // L'affichage est positionné sur 2024-2025 (année « connectée »).
    const yearStore = useYearStore();
    await yearStore.setViewYear(1);
    expect(yearStore.activeYear?.id).toBe(1);

    await openDeleteFor(wrapper, '2024-2025');
    await fillDoubleConfirmation(wrapper, '2024-2025');
    await clickConfirmDelete(wrapper);

    // Liste rafraîchie sans la supprimée, store resynchronisé.
    expect(yearStore.list.some((y) => y.id === 1)).toBe(false);
    // Rebascule auto : l'affichage pointe vers la plus récente restante.
    expect(yearStore.activeYear?.id).toBe(2);
    expect(yearStore.activeYear?.schoolYear).toBe('2025-2026');
    const persisted = JSON.parse(localStorage.getItem('activeYear') ?? 'null');
    expect(persisted?.id).toBe(2);
    // Aucune trace de l'année supprimée dans le tableau.
    expect(wrapper.text()).not.toContain('2024-2025');
    wrapper.unmount();
  });

  it('dernière année supprimée → état vide propre, sans crash', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();

    const yearStore = useYearStore();
    await yearStore.setViewYear(1);
    // Seule l'année affichée existe : sa suppression vide la base.
    remaining = [{ ...yearDisplayed }];

    await openDeleteFor(wrapper, '2024-2025');
    await fillDoubleConfirmation(wrapper, '2024-2025');
    await clickConfirmDelete(wrapper);

    expect(yearStore.list.length).toBe(0);
    expect(yearStore.activeYear).toBeNull();
    expect(localStorage.getItem('activeYear')).toBeNull();
    // currentSchoolYear null-safe : chaîne vide, pas d'exception.
    expect(yearStore.currentSchoolYear).toBe('');
    wrapper.unmount();
  });
});
