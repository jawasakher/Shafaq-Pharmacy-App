import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateConsultationDto } from './dto/create-consultation.dto.js';

type Db = Prisma.TransactionClient;
const metadataSelect = { id: true, status: true, pharmacyId: true, createdAt: true } as const;
const messageStates = ['IN_PROGRESS', 'WAITING_FOR_CUSTOMER'];

@Injectable()
export class ConsultationService {
  constructor(private readonly prisma: PrismaService) {}

  async createConsultation(customerId: string, dto: CreateConsultationDto) {
    if (dto.pharmacyId && !await this.prisma.pharmacy.findFirst({ where: { id: dto.pharmacyId, approvalStatus: 'APPROVED' }, select: { id: true } })) {
      throw new ForbiddenException('Consultation pharmacy is not eligible');
    }
    try {
      return await this.prisma.consultation.create({ data: {
        customerId, symptoms: dto.symptoms, duration: dto.duration, age: dto.age,
        currentMedications: dto.currentMedications, allergies: dto.allergies,
        additionalDetails: dto.additionalDetails, pharmacyId: dto.pharmacyId, status: 'REQUESTED',
      } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Customer already has an active consultation');
      }
      throw error;
    }
  }

  async listCustomerConsultations(customerId: string) {
    return this.prisma.consultation.findMany({
      where: { customerId },
      include: {
        pharmacist: { select: { id: true, name: true, phone: true } },
        pharmacy: { select: { id: true, name: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async eligiblePharmacies(tx: Db, userId: string, role: 'OWNER' | 'PHARMACIST') {
    const memberships = await tx.pharmacyMember.findMany({
      where: { userId, role, status: 'ACTIVE', user: { role }, pharmacy: { approvalStatus: 'APPROVED' } },
      select: { pharmacyId: true }, orderBy: { pharmacyId: 'asc' },
    });
    if (!memberships.length) throw new ForbiddenException('User is not an active member of an approved pharmacy');
    return memberships.map(item => item.pharmacyId);
  }

  async listPendingConsultationsForPharmacist(userId: string, role: string) {
    if (role !== 'OWNER' && role !== 'PHARMACIST') throw new ForbiddenException('Pharmacy membership required');
    const pharmacyIds = await this.eligiblePharmacies(this.prisma, userId, role);
    // Pending requests contain only assignment metadata, never patient content.
    const pending = await this.prisma.consultation.findMany({
      where: { status: 'REQUESTED', pharmacistId: null, OR: [{ pharmacyId: { in: pharmacyIds } }, { pharmacyId: null }] },
      select: metadataSelect, orderBy: { createdAt: 'desc' },
    });
    if (role === 'OWNER') return pending;
    const assigned = await this.prisma.consultation.findMany({
      where: { pharmacistId: userId, pharmacyId: { in: pharmacyIds }, status: { in: ['ASSIGNED', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER'] } },
      include: { customer: { select: { id: true, name: true, phone: true } }, messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { createdAt: 'desc' },
    });
    return [...assigned, ...pending];
  }

  async assignConsultation(userId: string, role: string, consultationId: string, targetPharmacistId?: string) {
    if (role !== 'OWNER' && role !== 'PHARMACIST') throw new ForbiddenException('Pharmacy membership required');
    if (role === 'OWNER' && !targetPharmacistId) throw new ForbiddenException('Select an eligible pharmacist; owners cannot claim content access');
    if (role === 'PHARMACIST' && targetPharmacistId && targetPharmacistId !== userId) throw new ForbiddenException('Pharmacists may claim only for themselves');
    const pharmacistId = role === 'PHARMACIST' ? userId : targetPharmacistId!;
    return this.prisma.$transaction(async tx => {
      const actorPharmacyIds = await this.eligiblePharmacies(tx, userId, role);
      // CAS prevents two pharmacies from taking the same consultation.
      const consultation = await tx.consultation.findUnique({ where: { id: consultationId }, select: { id: true, pharmacyId: true, status: true, pharmacistId: true } });
      if (!consultation) throw new NotFoundException('Consultation not found');
      if (consultation.pharmacyId && !actorPharmacyIds.includes(consultation.pharmacyId)) throw new ForbiddenException('Consultation belongs to another pharmacy');
      const eligible = await this.eligiblePharmacies(tx, pharmacistId, 'PHARMACIST');
      const pharmacyId = consultation.pharmacyId ?? actorPharmacyIds.find(id => eligible.includes(id));
      if (!pharmacyId || !eligible.includes(pharmacyId)) throw new ForbiddenException('Pharmacist is not eligible for this pharmacy');
      const claimed = await tx.consultation.updateMany({
        where: { id: consultation.id, status: 'REQUESTED', pharmacistId: null, pharmacyId: consultation.pharmacyId },
        data: { pharmacistId, pharmacyId, status: 'IN_PROGRESS' },
      });
      if (claimed.count !== 1) throw new ConflictException('Consultation is already assigned or closed');
      await tx.consultationAssignmentHistory.create({ data: { consultationId: consultation.id, pharmacistId, assignedByUserId: userId } });
      // Owners never receive clinical content, even after assigning staff.
      return role === 'OWNER'
        ? tx.consultation.findUniqueOrThrow({ where: { id: consultation.id }, select: metadataSelect })
        : tx.consultation.findUniqueOrThrow({ where: { id: consultation.id } });
    });
  }

  private async participant(tx: Db, userId: string, role: string, consultationId: string) {
    const consultation = await tx.consultation.findUnique({ where: { id: consultationId }, select: { id: true, customerId: true, pharmacistId: true, pharmacyId: true, status: true } });
    if (!consultation) throw new NotFoundException('Consultation not found');
    if (role === 'CUSTOMER' && consultation.customerId === userId) return consultation;
    if (role === 'PHARMACIST' && consultation.pharmacistId === userId && consultation.pharmacyId) {
      const eligible = await this.eligiblePharmacies(tx, userId, 'PHARMACIST');
      if (eligible.includes(consultation.pharmacyId)) return consultation;
    }
    throw new ForbiddenException('User does not have access to consultation content');
  }

  async listMessages(userId: string, role: string, consultationId: string) {
    await this.participant(this.prisma, userId, role, consultationId);
    return this.prisma.chatMessage.findMany({ where: { consultationId }, include: { sender: { select: { id: true, name: true, role: true } } }, orderBy: { createdAt: 'asc' } });
  }

  async sendMessage(userId: string, role: string, consultationId: string, content: string) {
    return this.prisma.$transaction(async tx => {
      const consultation = await this.participant(tx, userId, role, consultationId);
      if (!messageStates.includes(consultation.status)) throw new ConflictException('Consultation is not open for messages');
      return tx.chatMessage.create({ data: { consultationId, senderId: userId, content }, include: { sender: { select: { id: true, name: true, role: true } } } });
    });
  }
}
