import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Address, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AddressDto } from './address.dto.js';

@Injectable()
export class AddressesService {
  constructor(private readonly prisma: PrismaService) {}

  private validated(input: AddressDto) {
    if (!input || typeof input !== 'object' ||
        Object.keys(input).some(key => !['type','label','address','latitude','longitude','isDefault'].includes(key)) ||
        !['HOME','WORK','OTHER'].includes(input.type) ||
        typeof input.address !== 'string' || !input.address.trim() || input.address.length > 500 ||
        (input.label !== undefined && (typeof input.label !== 'string' || input.label.length > 100)) ||
        typeof input.latitude !== 'number' || !Number.isFinite(input.latitude) || Math.abs(input.latitude) > 90 ||
        typeof input.longitude !== 'number' || !Number.isFinite(input.longitude) || Math.abs(input.longitude) > 180 ||
        (input.isDefault !== undefined && typeof input.isDefault !== 'boolean')) {
      throw new BadRequestException('Invalid address fields or coordinates');
    }
    return {
      type: input.type, label: input.label?.trim() || null, address: input.address.trim(),
      latitude: input.latitude, longitude: input.longitude,
      ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
    };
  }

  private response(address: Address) {
    return { id: address.id, userId: address.userId, type: address.type, ...(address.label !== null ? { label: address.label } : {}),
      address: address.address, latitude: Number(address.latitude), longitude: Number(address.longitude),
      isDefault: address.isDefault, createdAt: address.createdAt, updatedAt: address.updatedAt };
  }

  private async lockOwner(tx: Prisma.TransactionClient, userId: string) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  }

  async list(userId: string) {
    const addresses = await this.prisma.address.findMany({
      where: { userId }, orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }],
    });
    return { items: addresses.map(address => this.response(address)), nextCursor: null };
  }

  async create(userId: string, input: AddressDto) {
    const data = this.validated(input);
    return this.prisma.$transaction(async tx => {
      await this.lockOwner(tx,userId);
      if (data.isDefault) await tx.address.updateMany({ where: {userId,isDefault:true}, data:{isDefault:false} });
      return this.response(await tx.address.create({data:{...data,userId}}));
    });
  }

  async update(userId: string, addressId: string, input: AddressDto) {
    const data = this.validated(input);
    return this.prisma.$transaction(async tx => {
      await this.lockOwner(tx,userId);
      if (!await tx.address.findFirst({where:{id:addressId,userId},select:{id:true}})) throw new NotFoundException('Address not found');
      if (data.isDefault) await tx.address.updateMany({where:{userId,id:{not:addressId},isDefault:true},data:{isDefault:false}});
      const updated = await tx.address.updateMany({where:{id:addressId,userId},data});
      if (updated.count !== 1) throw new NotFoundException('Address not found');
      return this.response(await tx.address.findUniqueOrThrow({where:{id:addressId}}));
    });
  }

  async delete(userId: string, addressId: string) {
    await this.prisma.$transaction(async tx => {
      await this.lockOwner(tx,userId);
      const deleted = await tx.address.deleteMany({where:{id:addressId,userId}});
      if (deleted.count !== 1) throw new NotFoundException('Address not found');
    });
  }
}
