import { Transform, Type } from "class-transformer";
import {
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from "class-validator";
import { SLUG, WITH_OFFSET } from "../../domain/event";
import { trim, trimLower, VenueDto } from "./create-event.dto";

// Partial update: same rules as create for every field that is present.
// organization_id and timezone are not editable; status changes go through
// /publish and /cancel. Unknown fields are rejected by the global pipe.
export class UpdateEventDto {
  @IsOptional() @Transform(trim) @IsString() @Length(1, 120) title?: string;

  @IsOptional() @Transform(trimLower) @IsString() @Matches(SLUG) slug?: string;

  @IsOptional() @Transform(trim) @IsString() @Length(1, 2000) description?: string;

  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(WITH_OFFSET)
  starts_at?: string;

  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(WITH_OFFSET)
  ends_at?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => VenueDto)
  venue?: VenueDto;
}
