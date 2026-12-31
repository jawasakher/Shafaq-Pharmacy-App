import { PrismaService } from '../prisma/prisma.service.js';
import { requireTestDatabaseUrl, verifyTestDatabaseUrl } from '../prisma/test-database-guard.js';

// A production/admin enrollment policy is not established by this synthetic fixture helper.
// Never load dotenv, read DATABASE_URL or mutate an unmarked database.
async function bootstrapSyntheticAdmin() {
  if (process.env.NODE_ENV !== 'test') throw new Error('Admin bootstrap is restricted to isolated synthetic tests');
  const target=requireTestDatabaseUrl();
  await verifyTestDatabaseUrl(target.url);
  const phone=process.env.ADMIN_BOOTSTRAP_PHONE?.trim();
  if(!phone||!/^\+[1-9]\d{7,14}$/.test(phone))throw new Error('A synthetic canonical phone is required');
  const prisma=new PrismaService();
  try {
    await prisma.onModuleInit();
    await prisma.$transaction(async tx=>{
      const user=await tx.user.findUniqueOrThrow({where:{phone},select:{id:true}});
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id"=${user.id} FOR UPDATE`;
      await tx.user.update({where:{id:user.id},data:{role:'ADMIN'}});
      await tx.authSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
      await tx.deviceToken.deleteMany({where:{userId:user.id}});
    });
    console.log('Synthetic administrator fixture prepared');
  } finally {await prisma.$disconnect();}
}
bootstrapSyntheticAdmin().catch(()=>{console.error('Synthetic admin fixture refused or failed');process.exitCode=1;});
