import { IsIn,IsInt,IsISO8601,IsString,Length,Max,Min } from 'class-validator';
export class VerificationApplicationDto {
  @IsIn(['FACILITY','PROFESSIONAL']) kind!:'FACILITY'|'PROFESSIONAL';
  @IsString() @Length(1,64) pharmacyId!:string;
  @IsString() @Length(11,200) sourceReference!:string;
  @IsString() @Length(1,100) sourceVersion!:string;
  @IsISO8601({strict:true,strictSeparator:true}) expiresAt!:string;
}
export class VerificationDecisionDto {
  @IsIn(['APPROVED','REJECTED','REVOKED']) decision!:'APPROVED'|'REJECTED'|'REVOKED';
  @IsInt() @Min(1) @Max(2147483646) expectedVersion!:number;
}
