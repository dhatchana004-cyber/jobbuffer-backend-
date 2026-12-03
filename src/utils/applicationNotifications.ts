import { sendApplicationReceivedEmail } from '../services/emailService';

/**
 * Create candidate in-app notification and dispatch confirmation email for a submitted job application.
 */
export async function dispatchApplicationConfirmation(
  prismaClient: any,
  params: {
    jobId: string;
    user: { id: string; email?: string | null; name?: string | null };
    fallbackTitle?: string;
    fallbackCompanyName?: string;
    fallbackCompanyId?: string;
  }
): Promise<void> {
  const { jobId, user, fallbackTitle, fallbackCompanyName, fallbackCompanyId } = params;
  if (!user?.id) return;

  try {
    const jobDetails = await prismaClient.job.findUnique({
      where: { id: jobId },
      include: { company: true }
    });

    const companyName = jobDetails?.company?.name || fallbackCompanyName || 'Recruiter Company';
    const jobTitle = jobDetails?.title || fallbackTitle || 'Open Position';
    const companyId = jobDetails?.companyId || jobDetails?.company?.id || fallbackCompanyId;

    await prismaClient.notification.create({
      data: {
        userId: user.id,
        title: 'Application Received',
        message: `Your application for "${jobTitle}" at ${companyName} has been received.`,
        type: 'APPLICATION',
        link: '/(tabs)/applications'
      }
    });

    if (user.email) {
      sendApplicationReceivedEmail(
        user.email,
        user.name || 'Candidate',
        jobTitle,
        companyName,
        companyId
      ).catch((emailErr: any) => {
        console.warn('[EMAIL] Application confirmation delivery error:', emailErr?.message);
      });
    }
  } catch (confErr: any) {
    console.warn('Confirmation trigger error:', confErr?.message);
  }
}
