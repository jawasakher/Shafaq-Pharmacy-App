import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min, Matches, ValidateIf } from 'class-validator';

export class CatalogDraftDto {
  @IsString() @Length(1,200) genericName!: string;
  @IsString() @Length(1,200) tradeName!: string;
  @IsString() @Length(1,100) strength!: string;
  @IsString() @Length(1,100) dosageForm!: string;
  @IsString() @Length(1,100) packageDescription!: string;
  @IsOptional() @IsString() @Matches(/^[0-9]{8,14}$/) barcode?: string;
  @IsString() @Length(1,500) sourceReference!: string;
  @IsString() @Length(1,100) sourceVersion!: string;
}
export class CatalogReviewDto {
  @IsString() @Length(1,64) pharmacyId!: string;
}
export class StockUpdateDto {
  @IsIn(['AVAILABLE','OUT_OF_STOCK','UNKNOWN']) availability!: 'AVAILABLE'|'OUT_OF_STOCK'|'UNKNOWN';
  @ValidateIf((_object,value) => value !== null) @IsInt() @Min(0) @Max(2147483647) quantity!: number|null;
  @IsInt() @Min(0) @Max(2147483646) expectedVersion!: number;
}
