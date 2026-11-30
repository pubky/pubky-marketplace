import { useTranslations } from 'next-intl';
import { LEGAL_ENTITY_NAME } from '@/config/legal';
import { Container } from '@/atoms/Container/Container';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/atoms/Dialog/Dialog';
import { Link } from '@/atoms/Link/Link';
import { LinkButton } from '@/atoms/LinkButton/LinkButton';
import { List } from '@/atoms/List/List';
import { Typography } from '@/atoms/Typography/Typography';

const EMAIL_PRIVACY_URL = 'mailto:privacy@synonym.to';

interface DialogPrivacyProps {
  trigger?: React.ReactNode;
}

export function DialogPrivacy({ trigger }: DialogPrivacyProps) {
  const terms = useTranslations('InterfaceText');
  const ui = useTranslations('DialogPrivacy');
  const baseCSS = 'text-muted-foreground text-base font-normal';

  const defaultTrigger = <LinkButton>{ui('privacyPolicy')}</LinkButton>;

  return (
    <Dialog>
      <DialogTrigger asChild>{trigger || defaultTrigger}</DialogTrigger>
      <DialogContent className="sm:max-w-xl" hiddenTitle={ui('privacyPolicy')}>
        <DialogHeader className="pr-6">
          <DialogTitle>{ui('privacyPolicy')}</DialogTitle>
        </DialogHeader>
        <Container className="h-[320px] overflow-y-auto pr-4">
          <Container className="flex-col gap-4">
            {/** Section 1 */}
            <Typography className={baseCSS}>{ui('effectiveDateJanuary292026')}</Typography>
            <Typography className={baseCSS}>
              {terms('scope')}
              <br />
              {ui('thisPrivacyPolicyPolicyDescribesHowRich', { entity: LEGAL_ENTITY_NAME })}
            </Typography>
            <Typography className={baseCSS}>
              {ui('policySummary')}
              <br />
              {ui('thisSummaryOffersAConciseOverviewOfHowRich', { entity: LEGAL_ENTITY_NAME })}
            </Typography>

            {/** Section 2 */}
            <Typography className={baseCSS}>
              {ui('noticeAtCollection')}
              <br />
              {ui('weCollectAndInThePast12Months')}
            </Typography>
            <Typography className={baseCSS}>{ui('weWillRetainEachOfTheseCategoriesOf')}</Typography>

            {/** Section 3 */}
            <Typography className={baseCSS}>{ui('typesOfInformationWeCollect')}</Typography>
            <Typography className={baseCSS}>{ui('weCollectInformationFromYouAndAboutYou')}</Typography>
            <List>
              <li>{ui.rich('identifiersRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('phoneNumberRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('informationYouSubmitRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('deviceInformationRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('paymentInformationRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('profileInformationRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('contentYouPostRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('socialConnectionsRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('bookmarksRich', { b: (text) => <strong>{text}</strong> })}</li>
            </List>

            {/** Section 4 */}
            <Typography className={baseCSS}>{ui('legalBasis')}</Typography>
            <Typography className={baseCSS}>{ui('weMustHaveALawfulBasisAValid')}</Typography>
            <List>
              <li>{ui.rich('consentRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>
                {ui.rich('keepingToOurContractsAndAgreementsWithYouRich', { b: (text) => <strong>{text}</strong> })}
              </li>
              <li>{ui.rich('legalObligationsRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('legitimateInterestsRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('substantialPublicInterestRich', { b: (text) => <strong>{text}</strong> })}</li>
            </List>

            {/** Section 5 */}
            <Typography className={baseCSS}>{ui('howWeCollectYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('weCollectYourInformationInDifferentWaysBelow')}</Typography>
            <List>
              <li>{ui.rich('directlyFromYouRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('passivelyRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('fromThirdPartiesRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('byCombiningInformationRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>
                {ui.rich('privacyFocusedAnalyticsToHelpOperateSecureAndRich', { b: (text) => <strong>{text}</strong> })}
              </li>
            </List>

            {/** Section 6 */}
            <Typography className={baseCSS}>{ui('howWeUseYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('examplesOfHowWeMayUseYourInformation')}</Typography>
            <List>
              <li>{ui.rich('toRunAndImproveOurPlatformAndBusinessRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('toRespondToYourRequestsOrQuestionsRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('forSecurityAndFraudPreventionPurposesRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('asOtherwisePermittedByLawOrAsWeRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>
                <strong>{ui('asRequestedOrDirectedByYou')}</strong>
              </li>
            </List>

            {/** Section 7 */}
            <Typography className={baseCSS}>{ui('humanVerification')}</Typography>
            <Typography className={baseCSS}>{ui('toPreventSpamAndVerifyYouAreNot')}</Typography>
            <Typography className={baseCSS}>
              {ui.rich('smsVerificationRich', { b: (text) => <strong>{text}</strong> })}
            </Typography>
            <List>
              <li>{ui('yourPhoneNumberStoredInHashedForm')}</li>
              <li>{ui('yourIpAddress')}</li>
              <li>{ui('yourDeviceUserAgent')}</li>
              <li>{ui('verificationAttemptsAtTimestamps')}</li>
            </List>
            <Typography className={baseCSS}>{ui('phoneNumberVerificationsAreRateLimitedToPrevent')}</Typography>
            <Typography className={baseCSS}>
              {ui.rich('lightningPaymentVerificationRich', { b: (text) => <strong>{text}</strong> })}
            </Typography>
            <List>
              <li>{ui('paymentHashInvoiceIdentifier')}</li>
              <li>{ui('paymentAmount')}</li>
              <li>{ui('paymentTimestamp')}</li>
            </List>
            <Typography className={baseCSS}>
              {ui('lightningPaymentsAreProcessedThroughOurOwnInfrastructure')}
            </Typography>
            <Typography className={baseCSS}>
              {ui.rich('inviteCodeVerificationRich', { b: (text) => <strong>{text}</strong> })}
            </Typography>
            <Typography className={baseCSS}>
              {ui.rich('localStorageRich', { b: (text) => <strong>{text}</strong> })}
            </Typography>
            <List>
              <li>{ui('yourProfileInformationAndPosts')}</li>
              <li>{ui('yourSocialConnectionsFollowingFollowersFriends')}</li>
              <li>{ui('cachedContentFromUsersYouInteractWith')}</li>
              <li>{ui('notificationHistory')}</li>
              <li>{ui('bookmarkedPosts')}</li>
              <li>{ui('mediaFileMetadata')}</li>
            </List>
            <Typography className={baseCSS}>{ui('thisDataRemainsOnYourDeviceAndSyncs')}</Typography>

            {/** Section 8 */}
            <Typography className={baseCSS}>{ui('howWeShareYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('weMayShareYourInformationInTheFollowing')}</Typography>
            <List>
              <li>{ui.rich('internallyRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('withOurServiceProvidersRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('onThePlatformRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('withAnySuccessorsToAllOrPartOfRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('toComplyWithTheLawOrToProtectRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>
                <strong>{ui('forOtherReasonsWeMayDescribeToYou')}</strong>
              </li>
              <li>
                <strong>{ui('asRequestedOrDirectedByYou')}</strong>
              </li>
            </List>

            {/** Section 9 */}
            <Typography className={baseCSS}>{ui('childrenUnder18')}</Typography>
            <Typography className={baseCSS}>
              {ui.rich('thePlatformWhereThisPolicyIsLocatedIsRich', {
                email: (text) => <Link href={EMAIL_PRIVACY_URL}>{text}</Link>,
                link: (text) => (
                  <Link
                    target="_blank"
                    href="https://www.consumer.ftc.gov/articles/0031-protecting-your-childs-privacy-online"
                  >
                    {text}
                  </Link>
                ),
              })}
            </Typography>

            {/** Section 10 */}
            <Typography className={baseCSS}>{ui('choicesRegardingYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('youHaveCertainChoicesAboutHowWeUse')}</Typography>
            <Typography className={baseCSS}>{ui('smsMessages')}</Typography>
            <Typography className={baseCSS}>{ui('weMaySendYouSmsMessagesInOrder')}</Typography>
            <Typography className={baseCSS}>{ui('cookiesOtherTrackingTechnologies')}</Typography>
            <List>
              <li>
                {ui.rich('cookiesRich', {
                  b: (text) => <strong>{text}</strong>,
                  link: (text) => (
                    <Link
                      target="_blank"
                      href="https://www.networkadvertising.org/understanding-online-advertising/what-are-my-options"
                    >
                      {text}
                    </Link>
                  ),
                })}
              </li>
            </List>
            <Typography className={baseCSS}>{ui('ourDoNotTrackPolicy')}</Typography>
            <List>
              <li>{ui.rich('someBrowsersHaveDoNotTrackFeaturesThatRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui('optionsYouSelectAreBrowserAndDeviceSpecific')}</li>
            </List>

            {/** Section 11 */}
            <Typography className={baseCSS}>{ui('yourPrivacyRights')}</Typography>
            <Typography className={baseCSS}>{ui('basedOnYourStateOrCountryOfResidence')}</Typography>
            <List>
              <li>{ui.rich('noticeRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('accessRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('deletionRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('correctionRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('erasureRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('objectToSpecificProcessingRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('restrictProcessingRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('withdrawConsentRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>
                {ui.rich('limitTheUseOrDisclosureOfSensitivePersonalRich', { b: (text) => <strong>{text}</strong> })}
              </li>
              <li>{ui.rich('optOutOfTheSaleOrSharingOfRich', { b: (text) => <strong>{text}</strong> })}</li>
              <li>{ui.rich('complaintRich', { b: (text) => <strong>{text}</strong> })}</li>
            </List>
            <Typography className={baseCSS}>{ui('agentsThatYouHaveAuthorizedToActOn')}</Typography>
            <Typography className={baseCSS}>{ui('synonymOrThirdPartyProvidersMayUseMachine')}</Typography>
            <Typography className={baseCSS}>
              {ui.rich('individualsWhoWishToExerciseTheirRightsAsRich', {
                email: (text) => <Link href={EMAIL_PRIVACY_URL}>{text}</Link>,
              })}
            </Typography>
            <Typography className={baseCSS}>{ui('shouldYouWishToReportAComplaintOr')}</Typography>

            {/** Section 12 */}
            <Typography className={baseCSS}>{ui('security')}</Typography>
            <Typography className={baseCSS}>{ui('theInternetIsNot100SecureWeCannot')}</Typography>

            {/** Section 13 */}
            <Typography className={baseCSS}>{ui('storageAndTransferOfInformation')}</Typography>
            <Typography className={baseCSS}>{ui('dueToTheDecentralizedNatureOfThePlatform')}</Typography>
            <Typography className={baseCSS}>{ui('wherePersonalDataIsTransferredOutsideTheEuropean')}</Typography>

            {/** Section 14 */}
            <Typography className={baseCSS}>{terms('links')}</Typography>
            <Typography className={baseCSS}>{ui('ourPlatformMayContainLinksToOtherThird')}</Typography>
            <Typography className={baseCSS}>{ui('whenYouViewPostsContainingLinksToVideo')}</Typography>

            {/** Section 15 */}
            <Typography className={baseCSS}>{ui('howToContactUs')}</Typography>
            <Typography className={baseCSS}>
              {ui.rich('ifYouHaveAnyQuestionsCommentsOrConcernsRich', {
                email: (text) => <Link href={EMAIL_PRIVACY_URL}>{text}</Link>,
              })}
            </Typography>

            {/** Section 16 */}
            <Typography className={baseCSS}>{ui('changesInPolicy')}</Typography>
            <Typography className={baseCSS}>{ui('fromTimeToTimeWeMayChangeOur')}</Typography>
          </Container>
        </Container>
      </DialogContent>
    </Dialog>
  );
}
