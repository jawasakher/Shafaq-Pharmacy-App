import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class CreateSupportDto {
  @IsIn(['GENERAL','ORDER','DELIVERY','PAYMENT','INCIDENT']) category!: 'GENERAL'|'ORDER'|'DELIVERY'|'PAYMENT'|'INCIDENT';
  @IsString() @Length(1,120) subject!: string;
  @IsString() @Length(1,2000) description!: string;
  @IsOptional() @IsString() @Length(1,64) orderId?: string;
}
export class SupportMessageDto {
  @IsString() @Length(1,2000) message!: string;
  @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}
export class SupportStatusDto {
  @IsIn(['IN_REVIEW','RESOLVED']) status!: 'IN_REVIEW'|'RESOLVED';
  @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}
