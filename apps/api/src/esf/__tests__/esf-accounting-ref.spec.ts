import { Prisma, SettlementStepType } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seal } from '../../common/secret-box';
import { EsfService } from '../esf.service';
import { esfAccountingRef, esfDraftReviewSignature, matchSettlement } from '../esf-matching';
import { exchangeCode } from '../esf-xml';
import { EsfXmlPrepareError } from '../esf-xml.client';

afterEach(() => vi.unstubAllEnvs());

describe('Номер учётной системы новых ЭСФ', () => {
  it.each(['CRM-15-a81a719d', 'АВР-2026-001', null])('использует ID расчёта вместо номера акта %s или копируемой ЭСФ', async (actNumber) => {
    vi.stubEnv('ESF_SECRET_KEY', 'ab'.repeat(32));
    const id = 'cmup4kfzx003rp520mmvcigam';
    const prisma = {
      companySettings: { findUnique: vi.fn().mockResolvedValue({ esfLogin: 'test-login', esfPasswordEnc: seal('test-password') }) },
      settlement: { findFirst: vi.fn().mockResolvedValue({ id, contractId: 'contract', counterpartyId: 'company', year: 2026, month: 9, amount: new Prisma.Decimal(35000),
        contract: { title: 'Services', number: 'ДГ-000003/0326', startDate: new Date('2026-03-01T00:00:00Z') }, counterparty: { name: 'Test company' }, steps: [{ type: SettlementStepType.ISSUE_ESF, doneAt: null },
          { type: SettlementStepType.ISSUE_ACT, fileAssetId: 'act-pdf' }],
        documents: actNumber ? [{ type: 'AVR', number: actNumber }] : [] }) },
      fileAsset: { findFirst: vi.fn().mockResolvedValue({ mimeType: 'application/pdf', size: 100 }) },
      esfInvoice: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ uuid: 'source-uuid', crmRef: 'CRM-15-a81a719d' })
        .mockResolvedValueOnce({ id: 'new-esf', uuid: 'new-uuid', settlementId: id, settlementLinks: [{ settlementId: id }] }) },
    };
    const draft = { createByCopy: vi.fn().mockResolvedValue({ uuid: 'new-uuid' }) };
    const xml = { createDraft: vi.fn().mockResolvedValue({ uuid: 'new-uuid' }) };
    const links = { attach: vi.fn() };
    const service = new EsfService(prisma as never, {} as never, {} as never, draft as never, {} as never, links as never, xml as never);
    vi.spyOn(service, 'sync').mockResolvedValue({ fetched: 1, created: 1, updated: 0, matched: 1, unmatched: 0, errors: [] });
    vi.spyOn(service, 'findOneDto').mockResolvedValue({ id: 'new-esf' } as never);
    await service.createDraft('org', 'user', id, { sourceUuid: 'source-uuid', sourceSignature: 'a'.repeat(64), lines: [{ name: 'Services', quantity: 1, price: 35000 }] });
    // Загрузка идёт файлом XML; даты в нём в ISO, как ждёт портал.
    const crmRef = esfAccountingRef({ id, year: 2026, month: 9 });
    expect(crmRef).toMatch(/^ErkinAI\.Docs-2609-[0-9A-Z]{6}$/);
    expect(xml.createDraft).toHaveBeenCalledWith(expect.objectContaining({ crmRef, amount: 35000, sourceUuid: 'source-uuid',
      contractNumber: 'ДГ-0003/0326', contractDate: '2026-03-01', deliveryDate: '2026-09-30', note: 'Services — сентябрь 2026' }));
    expect(draft.createByCopy).not.toHaveBeenCalled();
    expect(links.attach).not.toHaveBeenCalled();
  });

  it('без периода пишет в примечание только договор и не трогает дату поставки', async () => {
    vi.stubEnv('ESF_SECRET_KEY', 'ab'.repeat(32));
    const id = 'set-no-period';
    const prisma = {
      companySettings: { findUnique: vi.fn().mockResolvedValue({ esfLogin: 'test-login', esfPasswordEnc: seal('test-password') }) },
      settlement: { findFirst: vi.fn().mockResolvedValue({ id, contractId: 'contract', counterpartyId: 'company', year: 2026, month: 12, amount: new Prisma.Decimal(30000),
        contract: { title: 'Голосовой ИИ', number: '09/1026', startDate: null }, counterparty: { name: 'Test company' }, steps: [{ type: SettlementStepType.ISSUE_ESF, doneAt: null },
          { type: SettlementStepType.ISSUE_ACT, fileAssetId: 'act-pdf' }], documents: [] }) },
      fileAsset: { findFirst: vi.fn().mockResolvedValue({ mimeType: 'application/pdf', size: 100 }) },
      esfInvoice: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ uuid: 'c29fa4b6-ced1-476d-8ffa-7025c12b9a89' })
        .mockResolvedValueOnce({ id: 'new-esf', uuid: 'new-uuid', settlementId: id, settlementLinks: [{ settlementId: id }] }) },
    };
    const xml = { createDraft: vi.fn().mockResolvedValue({ uuid: 'new-uuid' }) };
    const service = new EsfService(prisma as never, {} as never, {} as never, { createByCopy: vi.fn() } as never, {} as never, { attach: vi.fn() } as never, xml as never);
    vi.spyOn(service, 'sync').mockResolvedValue({ fetched: 1, created: 1, updated: 0, matched: 1, unmatched: 0, errors: [] });
    vi.spyOn(service, 'findOneDto').mockResolvedValue({ id: 'new-esf' } as never);
    await service.createDraft('org', 'user', id, { sourceUuid: 'c29fa4b6-ced1-476d-8ffa-7025c12b9a89', sourceSignature: 'a'.repeat(64),
      lines: [{ name: 'Голосовой ИИ', quantity: 1, price: 30000 }], withoutPeriod: true, deliveryDate: '2025-06-30' });
    expect(xml.createDraft).toHaveBeenCalledWith(expect.objectContaining({ note: 'Голосовой ИИ', deliveryDate: '2025-06-30' }));
    // Выбранный образец ищется только среди отправленных ЭСФ этого партнёра.
    expect(prisma.esfInvoice.findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({
      counterpartyId: 'company', uuid: 'c29fa4b6-ced1-476d-8ffa-7025c12b9a89' }) });
  });

  it('не берёт образцом чужую или неотправленную ЭСФ', async () => {
    vi.stubEnv('ESF_SECRET_KEY', 'ab'.repeat(32));
    const prisma = {
      companySettings: { findUnique: vi.fn().mockResolvedValue({ esfLogin: 'test-login', esfPasswordEnc: seal('test-password') }) },
      settlement: { findFirst: vi.fn().mockResolvedValue({ id: 's', contractId: 'contract', counterpartyId: 'company', year: 2026, month: 12, amount: new Prisma.Decimal(30000),
        contract: { title: 'Голосовой ИИ', number: '1', startDate: null }, counterparty: { name: 'Test company' }, steps: [{ type: SettlementStepType.ISSUE_ESF, doneAt: null },
          { type: SettlementStepType.ISSUE_ACT, fileAssetId: 'act-pdf' }], documents: [] }) },
      fileAsset: { findFirst: vi.fn().mockResolvedValue({ mimeType: 'application/pdf', size: 100 }) },
      esfInvoice: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(null) },
    };
    const service = new EsfService(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.draftPreview('org', 's', '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/Образец не найден/);
  });

  it('берёт номер и дату договора, поправленные менеджером в окне ЭСФ', async () => {
    vi.stubEnv('ESF_SECRET_KEY', 'ab'.repeat(32));
    const id = 'cmup4kfzx003rp520mmvcigam';
    const prisma = {
      companySettings: { findUnique: vi.fn().mockResolvedValue({ esfLogin: 'test-login', esfPasswordEnc: seal('test-password') }) },
      settlement: { findFirst: vi.fn().mockResolvedValue({ id, contractId: 'contract', counterpartyId: 'company', year: 2026, month: 11, amount: new Prisma.Decimal(197000),
        contract: { title: 'Голосовой ИИ', number: '09/1026', startDate: null }, counterparty: { name: 'Test company' }, steps: [{ type: SettlementStepType.ISSUE_ESF, doneAt: null },
          { type: SettlementStepType.ISSUE_ACT, fileAssetId: 'act-pdf' }], documents: [] }) },
      fileAsset: { findFirst: vi.fn().mockResolvedValue({ mimeType: 'application/pdf', size: 100 }) },
      esfInvoice: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ uuid: 'source-uuid' })
        .mockResolvedValueOnce({ id: 'new-esf', uuid: 'new-uuid', settlementId: id, settlementLinks: [{ settlementId: id }] }) },
    };
    const xml = { createDraft: vi.fn().mockResolvedValue({ uuid: 'new-uuid' }) };
    const service = new EsfService(prisma as never, {} as never, {} as never, { createByCopy: vi.fn() } as never, {} as never, { attach: vi.fn() } as never, xml as never);
    vi.spyOn(service, 'sync').mockResolvedValue({ fetched: 1, created: 1, updated: 0, matched: 1, unmatched: 0, errors: [] });
    vi.spyOn(service, 'findOneDto').mockResolvedValue({ id: 'new-esf' } as never);
    await service.createDraft('org', 'user', id, { sourceUuid: 'source-uuid', sourceSignature: 'a'.repeat(64),
      lines: [{ name: 'Голосовой ИИ', quantity: 1, price: 197000 }],
      contractNumber: '  ГК 26/02/125/ Р  ', contractDate: '2026-02-26' });
    expect(xml.createDraft).toHaveBeenCalledWith(expect.objectContaining({ contractNumber: 'ГК 26/02/125/ Р', contractDate: '2026-02-26' }));
  });

  it('после отвязки меняет код, сохраняет его при сбое и сопоставляет новый номер с тем же расчётом', async () => {
    vi.stubEnv('ESF_SECRET_KEY', 'ab'.repeat(32));
    const settlement = { id: 'set-1', year: 2026, month: 10, amount: new Prisma.Decimal(35000),
      contract: { title: 'Services', number: '1' }, counterparty: { name: 'Test company' },
      steps: [{ type: SettlementStepType.ISSUE_ESF }, { type: SettlementStepType.ISSUE_ACT, fileAssetId: 'act' }] };
    const base = esfAccountingRef(settlement);
    const ref2 = `${base}-R2`;
    const rawSignature = 'a'.repeat(64);
    const history = [{ crmRef: base }];
    const prisma = {
      companySettings: { findUnique: vi.fn().mockResolvedValue({ esfLogin: 'test', esfPasswordEnc: seal('test') }) },
      settlement: { findFirst: vi.fn().mockResolvedValue(settlement) },
      fileAsset: { findFirst: vi.fn().mockResolvedValue({ mimeType: 'application/pdf', size: 10 }) },
      esfInvoice: {
        // История номеров — для nextDraftRef; список образцов (с фильтром по статусу) здесь пуст.
        findMany: vi.fn(async ({ where }) => where.status ? [] : history),
        findFirst: vi.fn(async ({ where }) => where.status ? { uuid: 'source' } : where.uuid
          ? { id: 'new', settlementId: settlement.id } : null),
      },
    };
    const draft = { createByCopy: vi.fn(), getTemplate: vi.fn().mockResolvedValue({ lines: [], sourceSignature: rawSignature }) };
    const xml = { createDraft: vi.fn().mockRejectedValueOnce(new EsfXmlPrepareError('Interrupted', 'network')).mockResolvedValue({ uuid: 'new' }) };
    const service = new EsfService(prisma as never, {} as never, {} as never, draft as never, {} as never, {} as never, xml as never);
    vi.spyOn(service, 'sync').mockResolvedValue({ fetched: 1, created: 1, updated: 0, matched: 1, unmatched: 0, errors: [] });
    vi.spyOn(service, 'findOneDto').mockResolvedValue({ id: 'new' } as never);
    const preview = await service.draftPreview('org', settlement.id);
    const dto = { sourceUuid: 'source', sourceSignature: preview.sourceSignature, lines: [{ name: 'Services', quantity: 1, price: 35000 }] };
    expect(preview.crmRef).toBe(ref2);
    expect(preview.sourceSignature).not.toBe(rawSignature);
    await expect(service.createDraft('org', 'user', settlement.id, dto)).rejects.toThrow('Interrupted');
    await expect(service.createDraft('org', 'user', settlement.id, dto)).resolves.toEqual({ id: 'new' });
    expect(draft.createByCopy).not.toHaveBeenCalled();
    expect(xml.createDraft.mock.calls.map(([req]) => exchangeCode(req.crmRef))).toEqual([exchangeCode(ref2), exchangeCode(ref2)]);
    expect(exchangeCode(ref2)).not.toBe(exchangeCode(base));
    expect(matchSettlement({ crmRef: ref2, deliveryDate: null, amount: 35000 }, [
      { ...settlement, amount: 35000, hasEsf: false, contractTitle: 'Services', documentNumbers: [] },
    ])).toEqual({ kind: 'matched', settlementId: settlement.id, how: 'crmRef' });
    history.push({ crmRef: ref2 });
    const newPreview = await service.draftPreview('org', settlement.id);
    expect(newPreview.crmRef).toBe(`${base}-R3`);
    expect(newPreview.sourceSignature).toBe(esfDraftReviewSignature(rawSignature, newPreview.crmRef));
    expect(newPreview.sourceSignature).not.toBe(preview.sourceSignature);
  });
});
