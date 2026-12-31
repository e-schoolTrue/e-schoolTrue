import { AppDataSource } from '#electron/data-source';
import { GradeEntity } from '../entities/grade';
import { PaymentAnnualConfigEntity, TranchConfigEntity } from '../entities/paymentConfig';
import { In, Repository } from 'typeorm';

interface TrancheData {
  name: string;
  amount: number;
}

interface PaymentAnnualConfigData {
  id?: number;
  gradeId: string;
  tranches: TrancheData[];
}

export class PaymentAnnualConfigService {
  private annualConfigRepo: Repository<PaymentAnnualConfigEntity>;
  private trancheConfigRepo: Repository<TranchConfigEntity>;
  private gradeRepo: Repository<GradeEntity>;

  constructor() {
    const dataSource = AppDataSource.getInstance();
    this.annualConfigRepo = dataSource.getRepository(PaymentAnnualConfigEntity);
    this.trancheConfigRepo = dataSource.getRepository(TranchConfigEntity);
    this.gradeRepo = dataSource.getRepository(GradeEntity);
  }

  async findAll(): Promise<PaymentAnnualConfigEntity[]> {
    const rows = await this.annualConfigRepo.find({
      relations: ["grade", "tranches", "tranches.entries"],
      order: {
        grade: {
          name: 'ASC'
        },
        tranches: {
          position: 'ASC',
          id: 'ASC',
        },
      }
    });
    // Ordre d'imputation/affichage : position puis id (migration 180).
    for (const r of rows) {
      if (Array.isArray((r as any)?.tranches)) {
        (r as any).tranches.sort((a: any, b: any) =>
          (Number(a?.position ?? 0) - Number(b?.position ?? 0)) || (Number(a?.id ?? 0) - Number(b?.id ?? 0)));
      }
    }
    return rows;
  }

  async findOne(id: number): Promise<PaymentAnnualConfigEntity | null> {
    return this.annualConfigRepo.findOne({ where: { id }, relations: ["grade", "tranches", "tranches.entries"] });
  }

  async create(data: PaymentAnnualConfigData): Promise<PaymentAnnualConfigEntity> {
    const grade = await this.gradeRepo.findOne({ where: { id: Number(data.gradeId) } });
    if (!grade) {
      throw new Error('Grade not found');
    }

    const queryRunner = this.annualConfigRepo.manager.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const annualConfig = new PaymentAnnualConfigEntity();
      annualConfig.grade = grade;
      annualConfig.trancheCount = data.tranches.length;

      const savedAnnualConfig = await queryRunner.manager.save(annualConfig);

      const trancheEntities = data.tranches.map((trancheData, idx) => {
        const tranche = new TranchConfigEntity();
        tranche.tranchName = trancheData.name;
        tranche.amount = trancheData.amount;
        tranche.position = idx;
        tranche.paymentAnnualConfig = savedAnnualConfig;
        return tranche;
      });

      await queryRunner.manager.save(trancheEntities);

      await queryRunner.commitTransaction();
      return savedAnnualConfig;

    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async update(data: PaymentAnnualConfigData): Promise<PaymentAnnualConfigEntity> {
    if (!data.id) {
      throw new Error('Update operation requires an ID.');
    }

    const queryRunner = this.annualConfigRepo.manager.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const annualConfig = await queryRunner.manager.findOne(PaymentAnnualConfigEntity, { where: { id: data.id }, relations: ['tranches'] });
      if (!annualConfig) {
        throw new Error('PaymentAnnualConfig not found');
      }

      // Update tranche count
      annualConfig.trancheCount = data.tranches.length;

      // Delete old tranches
      if (annualConfig.tranches && annualConfig.tranches.length > 0) {
        const oldTrancheIds = annualConfig.tranches.map(t => t.id);
        await queryRunner.manager.delete(TranchConfigEntity, { id: In(oldTrancheIds) });
      }

      // Create new tranches
      const newTrancheEntities = data.tranches.map((trancheData, idx) => {
        const tranche = new TranchConfigEntity();
        tranche.tranchName = trancheData.name;
        tranche.amount = trancheData.amount;
        tranche.position = idx;
        tranche.paymentAnnualConfig = annualConfig;
        return tranche;
      });

      await queryRunner.manager.save(newTrancheEntities);
      const updatedAnnualConfig = await queryRunner.manager.save(annualConfig);

      await queryRunner.commitTransaction();
      return updatedAnnualConfig;

    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async delete(id: number): Promise<{ success: boolean }> {
    // The CASCADE option on the entity should handle deletion of child tranches.
    const result = await this.annualConfigRepo.delete(id);
    if (result.affected === 0) {
      throw new Error('Config not found');
    }
    return { success: true };
  }
}