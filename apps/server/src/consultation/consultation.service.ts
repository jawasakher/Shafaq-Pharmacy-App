import {
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type ConsultationStatus } from '@prisma/client';
import { assertSyntheticVerificationMode,requireFacilityVerification,requireProfessionalVerification } from '../verification/verification-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateConsultationDto } from './dto/create-consultation.dto.js';

type Db = Prisma.TransactionClient;
const metadataSelect = {
  id: true,
  status: true,
  pharmacyId: true,
  createdAt: true,
  updatedAt: true,
  pharmacy: { select: { id: true, name: true } },
  pharmacist: { select: { id: true, name: true } },
} as const;
const detailsSelect = {
  ...metadataSelect,
  symptoms: true,
  duration: true,
  age: true,
  currentMedications: true,
  allergies: true,
  additionalDetails: true,
  customer: { select: { id: true, name: true } },
} as const;
const messageSelect = {
  id: true,
  content: true,
  createdAt: true,
  sender: { select: { id: true, name: true, role: true } },
} as const;
const activeStates: ConsultationStatus[] = [
  'REQUESTED',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_FOR_CUSTOMER',
];
const messageStates: ConsultationStatus[] = [
  'IN_PROGRESS',
  'WAITING_FOR_CUSTOMER',
];

@Injectable()
export class ConsultationService {
  constructor(private readonly prisma: PrismaService) {}

  async createConsultation(customerId: string, dto: CreateConsultationDto) {
    try {
      return await this.atomic(async (tx) => {
        if (
          dto.pharmacyId &&
          !(await tx.pharmacy.findFirst({
            where: { id: dto.pharmacyId, approvalStatus: 'APPROVED' },
            select: { id: true },
          }))
        ) {
          throw new ForbiddenException('Consultation pharmacy is not eligible');
        }
        await assertSyntheticVerificationMode(tx);
        if(dto.pharmacyId)await requireFacilityVerification(tx,dto.pharmacyId);
        return tx.consultation.create({
          data: {
            customerId,
            symptoms: dto.symptoms.trim(),
            duration: dto.duration.trim(),
            age: dto.age,
            currentMedications: dto.currentMedications?.trim(),
            allergies: dto.allergies?.trim(),
            additionalDetails: dto.additionalDetails?.trim(),
            pharmacyId: dto.pharmacyId,
            status: 'REQUESTED',
          },
          select: detailsSelect,
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Customer already has an active consultation',
        );
      }
      throw error;
    }
  }

  async listCustomerConsultations(customerId: string) {
    return this.read(async (tx) =>
      tx.consultation.findMany({
        where: { customerId },
        select: metadataSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
    );
  }

  private async eligiblePharmacies(
    tx: Db,
    userId: string,
    role: 'OWNER' | 'PHARMACIST',
  ) {
    const memberships = await tx.pharmacyMember.findMany({
      where: {
        userId,
        role,
        status: 'ACTIVE',
        user: { role },
        pharmacy: { approvalStatus: 'APPROVED' },
      },
      select: { pharmacyId: true },
      orderBy: { pharmacyId: 'asc' },
    });
    if (!memberships.length)
      throw new ForbiddenException(
        'User is not an active member of an approved pharmacy',
      );
    return memberships.map((item) => item.pharmacyId);
  }

  async listPendingConsultationsForPharmacist(userId: string, role: string) {
    if (role !== 'OWNER' && role !== 'PHARMACIST')
      throw new ForbiddenException('Pharmacy membership required');
    return this.read(async (tx) => {
      const pharmacyIds = await this.eligiblePharmacies(tx, userId, role);
      const pending = await tx.consultation.findMany({
        where: {
          status: 'REQUESTED',
          pharmacistId: null,
          OR: [{ pharmacyId: { in: pharmacyIds } }, { pharmacyId: null }],
        },
        select: metadataSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      const assigned = await tx.consultation.findMany({
        where: {
          pharmacyId: { in: pharmacyIds },
          ...(role === 'PHARMACIST' ? { pharmacistId: userId } : {}),
          status: {
            in: [
              'ASSIGNED',
              'IN_PROGRESS',
              'WAITING_FOR_CUSTOMER',
              'COMPLETED',
              'CANCELLED',
              'EXPIRED',
            ],
          },
        },
        select: metadataSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      // All queue responses contain only assignment metadata. Clinical details are available at the participant-only detail endpoint.
      return [
        ...assigned.map((item) => ({
          ...item,
          canRead: role === 'PHARMACIST',
        })),
        ...pending.map((item) => ({
          ...item,
          canRead: false,
          assignmentMode: role === 'OWNER' ? 'OWNER' : 'SELF',
        })),
      ];
    });
  }

  async listEligiblePharmacists(userId: string, consultationId: string) {
    return this.read(async (tx) => {
      const pharmacyIds = await this.eligiblePharmacies(tx, userId, 'OWNER');
      const request = await tx.consultation.findUnique({
        where: { id: consultationId },
        select: { pharmacyId: true, status: true, pharmacistId: true },
      });
      if (!request) throw new NotFoundException('Consultation not found');
      if (request.pharmacyId && !pharmacyIds.includes(request.pharmacyId))
        throw new ForbiddenException(
          'Consultation belongs to another pharmacy',
        );
      if (request.status !== 'REQUESTED' || request.pharmacistId)
        throw new ConflictException(
          'Consultation is already assigned or closed',
        );
      const memberships = await tx.pharmacyMember.findMany({
        where: {
          pharmacyId: request.pharmacyId ?? { in: pharmacyIds },
          role: 'PHARMACIST',
          status: 'ACTIVE',
          user: { role: 'PHARMACIST' },
          pharmacy: { approvalStatus: 'APPROVED' },
        },
        select: { user: { select: { id: true, name: true } } },
        orderBy: { userId: 'asc' },
      });
      return [
        ...new Map(memberships.map(({ user }) => [user.id, user])).values(),
      ];
    });
  }

  async assignConsultation(
    userId: string,
    role: string,
    consultationId: string,
    targetPharmacistId?: string,
  ) {
    if (role !== 'OWNER' && role !== 'PHARMACIST')
      throw new ForbiddenException('Pharmacy membership required');
    if (role === 'OWNER' && !targetPharmacistId)
      throw new ForbiddenException(
        'Select an eligible pharmacist; owners cannot claim content access',
      );
    if (
      role === 'PHARMACIST' &&
      targetPharmacistId &&
      targetPharmacistId !== userId
    )
      throw new ForbiddenException('Pharmacists may claim only for themselves');
    const pharmacistId = role === 'PHARMACIST' ? userId : targetPharmacistId!;
    return this.atomic(async (tx) => {
      await this.lockConsultation(tx, consultationId);
      const actorPharmacyIds = await this.eligiblePharmacies(tx, userId, role);
      const consultation = await tx.consultation.findUniqueOrThrow({
        where: { id: consultationId },
        select: {
          id: true,
          pharmacyId: true,
          customerId: true,
          status: true,
          pharmacistId: true,
        },
      });
      if (
        consultation.pharmacyId &&
        !actorPharmacyIds.includes(consultation.pharmacyId)
      )
        throw new ForbiddenException(
          'Consultation belongs to another pharmacy',
        );
      const eligible = await this.eligiblePharmacies(
        tx,
        pharmacistId,
        'PHARMACIST',
      );
      const pharmacyId =
        consultation.pharmacyId ??
        actorPharmacyIds.find((id) => eligible.includes(id));
      if (!pharmacyId || !eligible.includes(pharmacyId))
        throw new ForbiddenException(
          'Pharmacist is not eligible for this pharmacy',
        );
      await requireProfessionalVerification(tx,pharmacyId,pharmacistId);
      const claimed = await tx.consultation.updateMany({
        where: {
          id: consultation.id,
          status: 'REQUESTED',
          pharmacistId: null,
          pharmacyId: consultation.pharmacyId,
        },
        data: { pharmacistId, pharmacyId, status: 'ASSIGNED' },
      });
      if (claimed.count !== 1)
        throw new ConflictException(
          'Consultation is already assigned or closed',
        );
      await tx.consultationAssignmentHistory.create({
        data: {
          consultationId: consultation.id,
          pharmacistId,
          assignedByUserId: userId,
        },
      });
      await tx.notification.create({data:{userId:consultation.customerId,type:'CONSULTATION_STATUS',title:'تحديث الاستشارة',body:'تم تعيين صيدلي للاستشارة'}});
      if (pharmacistId !== userId) await tx.notification.create({data:{userId:pharmacistId,type:'CONSULTATION_STATUS',title:'تحديث الاستشارة',body:'تم تعيين استشارة لك داخل شفق'}});
      return tx.consultation.findUniqueOrThrow({
        where: { id: consultation.id },
        select: metadataSelect,
      });
    });
  }

  private async participant(
    tx: Db,
    userId: string,
    role: string,
    consultationId: string,
  ) {
    const consultation = await tx.consultation.findUnique({
      where: { id: consultationId },
      select: {
        id: true,
        customerId: true,
        pharmacistId: true,
        pharmacyId: true,
        status: true,
      },
    });
    if (!consultation) throw new NotFoundException('Consultation not found');
    if (
      role === 'CUSTOMER' &&
      consultation.customerId === userId &&
      (await tx.user.findFirst({
        where: { id: userId, role: 'CUSTOMER' },
        select: { id: true },
      }))
    )
      return consultation;
    if (
      role === 'PHARMACIST' &&
      consultation.pharmacistId === userId &&
      consultation.pharmacyId
    ) {
      const eligible = await this.eligiblePharmacies(tx, userId, 'PHARMACIST');
      if (eligible.includes(consultation.pharmacyId)) {
        await requireProfessionalVerification(tx,consultation.pharmacyId,userId);
        return consultation;
      }
    }
    throw new ForbiddenException(
      'User does not have access to consultation content',
    );
  }

  async getConsultation(userId: string, role: string, consultationId: string) {
    return this.read(async (tx) => {
      await this.participant(tx, userId, role, consultationId);
      const detail = await tx.consultation.findUniqueOrThrow({
        where: { id: consultationId },
        select: detailsSelect,
      });
      return { ...detail, viewerRole: role };
    });
  }

  async listMessages(userId: string, role: string, consultationId: string) {
    return this.read(async (tx) => {
      await this.participant(tx, userId, role, consultationId);
      return tx.chatMessage.findMany({
        where: { consultationId },
        select: messageSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
    });
  }

  async sendMessage(
    userId: string,
    role: string,
    consultationId: string,
    content: string,
  ) {
    return this.atomic(async (tx) => {
      await this.lockConsultation(tx, consultationId);
      const consultation = await this.participant(
        tx,
        userId,
        role,
        consultationId,
      );
      if (!messageStates.includes(consultation.status))
        throw new ConflictException('Consultation is not open for messages');
      if(!consultation.pharmacyId||!consultation.pharmacistId)throw new ConflictException('Consultation professional not assigned');
      await requireProfessionalVerification(tx,consultation.pharmacyId,consultation.pharmacistId);
      if (
        role === 'CUSTOMER' &&
        consultation.status === 'WAITING_FOR_CUSTOMER'
      ) {
        await this.changeState(
          tx,
          consultationId,
          'WAITING_FOR_CUSTOMER',
          'IN_PROGRESS',
        );
      }
      const message = await tx.chatMessage.create({
        data: { consultationId, senderId: userId, content: content.trim() },
        select: messageSelect,
      });
      const recipient = role === 'CUSTOMER' ? consultation.pharmacistId : consultation.customerId;
      if (recipient && (role !== 'CUSTOMER' || (consultation.pharmacyId && (await this.eligiblePharmacies(tx,recipient,'PHARMACIST')).includes(consultation.pharmacyId)))) await tx.notification.create({data:{userId:recipient,type:'CONSULTATION_MESSAGE',title:'رسالة جديدة',body:'لديك تحديث في الاستشارة داخل شفق'}});
      return message;
    });
  }

  async transition(
    userId: string,
    role: string,
    consultationId: string,
    action: 'start' | 'wait' | 'complete' | 'cancel',
  ) {
    return this.atomic(async (tx) => {
      await this.lockConsultation(tx, consultationId);
      const consultation = await this.participant(
        tx,
        userId,
        role,
        consultationId,
      );
      const transitions: Record<
        typeof action,
        { actor: string; from: ConsultationStatus[]; to: ConsultationStatus }
      > = {
        start: { actor: 'PHARMACIST', from: ['ASSIGNED'], to: 'IN_PROGRESS' },
        wait: {
          actor: 'PHARMACIST',
          from: ['IN_PROGRESS'],
          to: 'WAITING_FOR_CUSTOMER',
        },
        complete: {
          actor: 'PHARMACIST',
          from: ['IN_PROGRESS'],
          to: 'COMPLETED',
        },
        cancel: {
          actor: 'CUSTOMER',
          from: ['REQUESTED', 'ASSIGNED'],
          to: 'CANCELLED',
        },
      };
      const transition = transitions[action];
      if (role !== transition.actor)
        throw new ForbiddenException(
          'Consultation action is not permitted for this role',
        );
      if (
        !transition.from.includes(consultation.status) ||
        !activeStates.includes(consultation.status)
      )
        throw new ConflictException('Invalid consultation state transition');
      if(role==='PHARMACIST'){
        if(!consultation.pharmacyId||!consultation.pharmacistId)throw new ConflictException('Consultation professional not assigned');
        await requireProfessionalVerification(tx,consultation.pharmacyId,consultation.pharmacistId);
      }
      await this.changeState(
        tx,
        consultationId,
        consultation.status,
        transition.to,
      );
      if (action === 'cancel')
        await tx.consultationAssignmentHistory.updateMany({
          where: { consultationId, unassignedAt: null },
          data: { unassignedAt: new Date(), reason: 'CUSTOMER_CANCELLED' },
        });
      const recipient = role === 'CUSTOMER' ? consultation.pharmacistId : consultation.customerId;
      if (recipient && (role !== 'CUSTOMER' || (consultation.pharmacyId && (await this.eligiblePharmacies(tx,recipient,'PHARMACIST')).includes(consultation.pharmacyId)))) await tx.notification.create({data:{userId:recipient,type:'CONSULTATION_STATUS',title:'تحديث الاستشارة',body:'تغيرت حالة الاستشارة يمكنك متابعتها داخل شفق'}});
      return tx.consultation.findUniqueOrThrow({
        where: { id: consultationId },
        select: metadataSelect,
      });
    });
  }

  private async lockConsultation(tx: Db, id: string) {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "Consultation" WHERE "id" = ${id} FOR UPDATE`;
    if (rows.length !== 1)
      throw new NotFoundException('Consultation not found');
  }

  private async changeState(
    tx: Db,
    id: string,
    from: ConsultationStatus,
    to: ConsultationStatus,
  ) {
    const changed = await tx.consultation.updateMany({
      where: { id, status: from },
      data: { status: to },
    });
    if (changed.count !== 1)
      throw new ConflictException('Consultation changed concurrently');
  }

  private async atomic<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2034' ||
          (error.code === 'P2010' && this.isWriteConflict(error.meta)))
      )
        throw new ConflictException(
          'Consultation changed concurrently; refresh and retry',
        );
      if (
        error instanceof HttpException ||
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002')
      )
        throw error;
      throw new ServiceUnavailableException('Consultation service unavailable');
    }
  }

  private async read<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Consultation service unavailable');
    }
  }
  private isWriteConflict(meta: Record<string, unknown> | undefined): boolean {
    if (meta?.code === '40001') return true;
    const adapter = meta?.driverAdapterError as
      { cause?: { originalCode?: string; kind?: string } } | undefined;
    return (
      adapter?.cause?.originalCode === '40001' ||
      adapter?.cause?.kind === 'TransactionWriteConflict'
    );
  }
}
