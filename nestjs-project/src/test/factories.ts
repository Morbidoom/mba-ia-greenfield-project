import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';

export interface TestOwner {
  user: User;
  channel: Channel;
}

/** Inserts a confirmed user and its channel directly (no auth flow). */
export async function createUserWithChannel(
  dataSource: DataSource,
  password = 'not-a-real-hash',
): Promise<TestOwner> {
  const suffix = randomUUID().slice(0, 8);
  const user = await dataSource.getRepository(User).save({
    email: `owner-${suffix}@example.com`,
    password,
    is_confirmed: true,
  });
  const channel = await dataSource.getRepository(Channel).save({
    name: `owner_${suffix}`,
    nickname: `owner_${suffix}`,
    user_id: user.id,
  });
  return { user, channel };
}
