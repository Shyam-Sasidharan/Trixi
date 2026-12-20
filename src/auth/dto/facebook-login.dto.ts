import { IsNotEmpty, IsString } from 'class-validator';

export class FacebookLoginDto {
  @IsString()
  @IsNotEmpty({ message: 'Facebook access token is required' })
  accessToken!: string;
}
