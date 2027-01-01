import {
    IsArray,
    IsBoolean,
    IsOptional,
    IsInt,
    IsNotEmpty,
    IsNumberString,
    IsString,
    Min,
    MaxLength,
    ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class CreateOrderItemDto {
    @IsString()
    @IsNotEmpty()
    medicineName!: string;

    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(64)
    catalogProductId?: string;

    @IsInt()
    @Min(1)
    quantity!: number;
}

export class CreateOrderDto {
    @IsString()
    @IsNotEmpty()
    pharmacyId!: string;

    @IsString()
    @IsNotEmpty()
    deliveryAddress!: string;

    @IsNumberString()
    deliveryLatitude!: string;

    @IsNumberString()
    deliveryLongitude!: string;

    @IsBoolean()
    @IsOptional()
    requiresPrescription?: boolean;

    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateOrderItemDto)
    items!: CreateOrderItemDto[];
}