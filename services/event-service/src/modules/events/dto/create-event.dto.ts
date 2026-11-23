import { Transform, Type } from "class-transformer";
import {
  IsDefined,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;
const trimLower = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim().toLowerCase() : value;

// BR-FMT-04: same slug rule for organizations and events.
export const SLUG = /^[a-z0-9](?:-?[a-z0-9]){2,59}$/;
// BR-FMT-07: input must carry an explicit offset (frontend sends +07:00).
export const WITH_OFFSET = /(Z|[+-]\d{2}:\d{2})$/;
export const TIMEZONE = "Asia/Ho_Chi_Minh";

// BR-FMT-09: fixed keys {name, address}; empty strings allowed; extra keys are
// rejected by the global ValidationPipe (forbidNonWhitelisted).
export class VenueDto {
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string;
}

export class CreateEventDto {
  @Transform(trimLower) @IsUUID() organization_id!: string;

  @Transform(trim) @IsString() @Length(1, 120) title!: string; // BR-FMT-05

  @Transform(trimLower) @IsString() @Matches(SLUG) slug!: string;

  @Transform(trim) @IsString() @Length(1, 2000) description!: string; // BR-FMT-06

  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(WITH_OFFSET)
  starts_at!: string;

  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(WITH_OFFSET)
  ends_at!: string;

  // BR-FMT-08: constant at MUST; optional, but any other value is rejected.
  @IsOptional() @IsIn([TIMEZONE]) timezone?: string;

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => VenueDto)
  venue!: VenueDto;
}
