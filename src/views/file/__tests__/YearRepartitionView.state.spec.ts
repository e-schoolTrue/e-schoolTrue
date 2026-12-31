import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus, { ElMessage } from 'element-plus';
import { createPinia, setActivePinia } from 'pinia';
import YearRepartitionView from '../YearRepartitionView.vue';
import { useUserStore } from '@/stores/userStore';

vi.mock('@/components/schoolYear/YearRepartionForm.vue', () => ({
  default: { template: '<div data-testid="year-form" />' },
}));

const day = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const now = Date.now();

const periods = (s: number, e: number) => [{ name: 'T1', start: iso(s), end: iso(e) }];

// 4 états : En cours / Passée ouverte / Clôturée / À venir (dates dynamiques).
const yearCurrent = {
  id: 1, schoolYear: '2026-2027', periodConfigurations: periods(now - 60 * day, now + 200 * day),
  isCurrent: true, status: 'active',
};
const yearPastOpen = {
  id: 2, schoolYear: '2022-2023', periodConfigurations: periods(now - 700 * day, now - 400 * day),
  isCurrent: false, status: 'active',
};
const yearClosed = {
  id: 3, schoolYear: '2021-2022', periodConfigurations: periods(now - 1100 * day, now - 800 * day),
  isCurrent: false, status: 'closed',
};
const yearUpcoming = {
  id: 4, schoolYear: '2030-2031', periodConfigurations: periods(now + 200 * day, now + 400 * day),
  isCurrent: false, status: 'active',
};

function mountView() {
  return mount(YearRepartitionView, {
    attachTo: document.body,
    global: {
      plugins: [ElementPlus],
      stubs: { Icon: { template: '<span />' } },
    },
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  useUserStore().setUser({ id: 1, username: 'admin1', displayName: 'Admin', role: 'admin', isActive: true });
  vi.clearAllMocks();
  document.body.innerHTML = '';
  (window as any).ipcRenderer = {
    invoke: vi.fn(async (channel: string) => {
      if (channel === 'yearRepartition:getAll') {
        return { success: true, data: [{ ...yearCurrent }, { ...yearPastOpen }, { ...yearClosed }, { ...yearUpcoming }] };
      }
      return { success: true, data: null };
    }),
  };
  vi.spyOn(ElMessage, 'error').mockImplementation(() => undefined as never);
  vi.spyOn(ElMessage, 'success').mockImplementation(() => undefined as never);
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  delete (window as any).ipcRenderer;
});

describe('YearRepartitionView — badges État + filtre par état', () => {
  it('affiche les 4 badges : En cours / Passée ouverte / Clôturée / À venir', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();
    const text = wrapper.text();
    expect(text).toContain('En cours');
    expect(text).toContain('Passée ouverte');
    expect(text).toContain('Clôturée');
    expect(text).toContain('À venir');
    wrapper.unmount();
  });

  it('bannière passée ouverte : avertissement sans blocage (écriture autorisée)', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('non clôturée');
    expect(wrapper.text()).toContain('2022-2023');
    wrapper.unmount();
  });

  it('filtre par état : Passée ouverte ne garde que la ligne 2022-2023', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();
    const select = wrapper.findComponent({ name: 'ElSelect' });
    expect(select.exists()).toBe(true);
    await (select.vm as unknown as { $emit: (e: string, v: unknown) => void }).$emit('update:modelValue', 'past-open');
    await wrapper.vm.$nextTick();
    await flushPromises();
    const rows = wrapper.findAll('tbody tr');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('2022-2023');
    expect(rows[0].text()).toContain('Passée ouverte');
    wrapper.unmount();
  });

  it('filtre par état : Clôturée ne garde que la ligne clôturée', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();
    const select = wrapper.findComponent({ name: 'ElSelect' });
    await (select.vm as unknown as { $emit: (e: string, v: unknown) => void }).$emit('update:modelValue', 'closed');
    await wrapper.vm.$nextTick();
    await flushPromises();
    const rows = wrapper.findAll('tbody tr');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('Clôturée');
    wrapper.unmount();
  });

  it('ligne passée ouverte (admin) : bouton Clôturer actif, Modifier/Supprimer actifs (non clôturée)', async () => {
    const wrapper = mountView();
    await flushPromises();
    await wrapper.vm.$nextTick();
    const rows = wrapper.findAll('tbody tr');
    const pastRow = rows.find((r) => r.text().includes('Passée ouverte'));
    expect(pastRow, 'ligne passée ouverte présente').toBeDefined();
    const buttons = pastRow!.findAll('button');
    const cloturer = buttons.find((b) => b.text().includes('Clôturer'));
    expect(cloturer, 'bouton Clôturer présent').toBeDefined();
    expect((cloturer!.element as HTMLButtonElement).disabled).toBe(false);
    // Non clôturée → écriture encore autorisée : Modifier/Supprimer actifs.
    const modifier = buttons.find((b) => b.text().includes('Modifier'));
    const supprimer = buttons.find((b) => b.text().includes('Supprimer'));
    expect((modifier!.element as HTMLButtonElement).disabled).toBe(false);
    expect((supprimer!.element as HTMLButtonElement).disabled).toBe(false);
    wrapper.unmount();
  });
});
