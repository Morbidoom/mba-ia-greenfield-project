import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { BEARER_PREFIX } from '../auth.constants';
import { JwtPayload } from '../auth.types';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string>; user: unknown }>();
    const authHeader = request.headers?.authorization;
    const token = authHeader?.startsWith(BEARER_PREFIX)
      ? authHeader.slice(BEARER_PREFIX.length)
      : undefined;

    if (isPublic) {
      // Optional authentication (technical-decisions-phase-03-videos TD-10):
      // a valid token identifies the caller; a missing or invalid one is
      // ignored — public routes never answer 401.
      if (token) {
        request.user = await this.verifyOrUndefined(token);
      }
      return true;
    }

    if (!token) {
      throw new UnauthorizedException();
    }

    const payload = await this.verifyOrUndefined(token);
    if (!payload) {
      throw new UnauthorizedException();
    }
    request.user = payload;
    return true;
  }

  private async verifyOrUndefined(
    token: string,
  ): Promise<JwtPayload | undefined> {
    try {
      return await this.jwtService.verifyAsync<JwtPayload>(token);
    } catch {
      return undefined;
    }
  }
}
