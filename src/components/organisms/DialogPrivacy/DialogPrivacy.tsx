import { useTranslations } from 'next-intl';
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
  const productText = useTranslations('ProductCopy');
  const terms = useTranslations('InterfaceText');
  const ui = useTranslations('DialogPrivacy');
  const baseCSS = 'text-muted-foreground text-base font-normal';

  const defaultTrigger = <LinkButton>{ui('privacyPolicy')}</LinkButton>;

  return (
    <Dialog>
      <DialogTrigger asChild>{trigger || defaultTrigger}</DialogTrigger>
      <DialogContent className="sm:max-w-xl" hiddenTitle="Privacy Policy">
        <DialogHeader className="pr-6">
          <DialogTitle>{ui('privacyPolicy')}</DialogTitle>
        </DialogHeader>
        <Container className="h-[320px] overflow-y-auto pr-4">
          <Container className="flex-col gap-4">
            {/** Section 1 */}
            <Typography className={baseCSS}>{ui('effectiveDateJanuary292026')}</Typography>
            <Typography className={baseCSS}>
              {terms('scope')}
              <br /> {ui('thisPrivacyPolicyPolicyDescribesHow')} {productText('synonymSoftwareSADeCV')}{' '}
              {ui('treatsPersonalInformationOnThePubkyProgressiveWeb')}
            </Typography>
            <Typography className={baseCSS}>
              {ui('policySummary')}
              <br /> {ui('thisSummaryOffersAConciseOverviewOfHow')} {productText('synonymSoftwareSADeCV')}{' '}
              {ui('synonymCollectsUsesSharesAndProtectsYourPersonal')}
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
              <li>
                <strong>{ui('identifiers')}</strong> {ui('thisIncludesYourPubkyAddressAndCryptographicKeys')}
              </li>
              <li>
                <strong>{ui('phoneNumber')}</strong> {ui('weWillCollectYourPhoneNumberYouProvide')}
              </li>
              <li>
                <strong>{ui('informationYouSubmit')}</strong> {ui('weMayCollectAnyInformationThatYouSubmit')}
              </li>
              <li>
                <strong>{ui('deviceInformation')}</strong> {ui('forExampleWeMayCollectInformationAboutThe')}
              </li>
              <li>
                <strong>{ui('paymentInformation')}</strong> {ui('ifYouChooseTheLightningPaymentVerificationWe')}
              </li>
              <li>
                <strong>{ui('profileInformation')}</strong> {ui('weMayCollectInformationYouProvideWhenCreating')}
              </li>
              <li>
                <strong>{ui('contentYouPost')}</strong> {ui('thisIncludesPostsRepliesImagesVideosAndOther')}
              </li>
              <li>
                <strong>{ui('socialConnections')}</strong> {ui('thisIncludesInformationAboutUsersYouFollowUsers')}
              </li>
              <li>
                <strong>{ui('bookmarks')}</strong> {ui('thisIncludesPostsYouHaveBookmarkedForLater')}
              </li>
            </List>

            {/** Section 4 */}
            <Typography className={baseCSS}>{ui('legalBasis')}</Typography>
            <Typography className={baseCSS}>{ui('weMustHaveALawfulBasisAValid')}</Typography>
            <List>
              <li>
                <strong>{ui('consent')}</strong> {ui('youHaveAgreedToUsCollectingYourPersonal')}
              </li>
              <li>
                <strong>{ui('keepingToOurContractsAndAgreementsWithYou')}</strong>{' '}
                {ui('weNeedCertainPersonalDataToProvideOur')}
              </li>
              <li>
                <strong>{ui('legalObligations')}</strong> {ui('atTimesWeHaveALegalResponsibilityTo')}
              </li>
              <li>
                <strong>{ui('legitimateInterests')}</strong> {ui('weSometimesCollectAndUseYourPersonalData')}
              </li>
              <li>
                <strong>{ui('substantialPublicInterest')}</strong> {ui('whereWeProcessYourPersonalDataOrYour')}
              </li>
            </List>

            {/** Section 5 */}
            <Typography className={baseCSS}>{ui('howWeCollectYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('weCollectYourInformationInDifferentWaysBelow')}</Typography>
            <List>
              <li>
                <strong>{ui('directlyFromYou')}</strong> {ui('forExampleWhenYouCreateAProfilePost')}
              </li>
              <li>
                <strong>{ui('passively')}</strong> {ui('forExampleWhenYouVisitAndNavigateOur')}
              </li>
              <li>
                <strong>{ui('fromThirdParties')}</strong> {ui('weMayReceiveInformationAboutYouFromOther')}
              </li>
              <li>
                <strong>{ui('byCombiningInformation')}</strong> {ui('weMayCombineInformationThatWeCollectOffline')}
              </li>
              <li>
                <strong>{ui('privacyFocusedAnalyticsToHelpOperateSecureAnd')}</strong>{' '}
                {ui('weMayUsePrivacyFocusedAnalyticsServiceProviders')}
              </li>
            </List>

            {/** Section 6 */}
            <Typography className={baseCSS}>{ui('howWeUseYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('examplesOfHowWeMayUseYourInformation')}</Typography>
            <List>
              <li>
                <strong>{ui('toRunAndImproveOurPlatformAndBusiness')}</strong>{' '}
                {ui('weMayUseYourInformationToOperateAnd')}
              </li>
              <li>
                <strong>{ui('toRespondToYourRequestsOrQuestions')}</strong>{' '}
                {ui('thisMayIncludeRespondingToYourFeedback')}
              </li>
              <li>
                <strong>{ui('forSecurityAndFraudPreventionPurposes')}</strong>{' '}
                {ui('thisCouldIncludeProtectingOurCompanyAndConsumers')}
              </li>
              <li>
                <strong>{ui('asOtherwisePermittedByLawOrAsWe')}</strong> {ui('thisIncludesUsingYourDataAsRequiredTo')}
              </li>
              <li>
                <strong>{ui('asRequestedOrDirectedByYou')}</strong>
              </li>
            </List>

            {/** Section 7 */}
            <Typography className={baseCSS}>{ui('humanVerification')}</Typography>
            <Typography className={baseCSS}>{ui('toPreventSpamAndVerifyYouAreNot')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('smsVerification')}</strong> {ui('weUseAThirdPartySmsVerificationService')}
            </Typography>
            <List>
              <li>{ui('yourPhoneNumberStoredInHashedForm')}</li>
              <li>{ui('yourIpAddress')}</li>
              <li>{ui('yourDeviceUserAgent')}</li>
              <li>{ui('verificationAttemptsAtTimestamps')}</li>
            </List>
            <Typography className={baseCSS}>{ui('phoneNumberVerificationsAreRateLimitedToPrevent')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('lightningPaymentVerification')}</strong> {ui('asAnAlternativeYouMayVerifyThatYou')}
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
              <strong>{ui('inviteCodeVerification')}</strong> {ui('youMayAlsoVerifyYourAccountUsingAn')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('localStorage')}</strong> {ui('thePubkyAppStoresDataLocallyOnYour')}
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
              <li>
                <strong>{ui('internally')}</strong> {ui('weMayShareYourInformationWithOurParent')}
              </li>
              <li>
                <strong>{ui('withOurServiceProviders')}</strong> {ui('weMayShareYourInformationWithThirdParties')}
              </li>
              <li>
                <strong>{ui('onThePlatform')}</strong> {ui('ifYouChooseToMakePostsOnThe')}
              </li>
              <li>
                <strong>{ui('withAnySuccessorsToAllOrPartOf')}</strong> {ui('forExampleIfWeMergeWithAreAcquired')}
              </li>
              <li>
                <strong>{ui('toComplyWithTheLawOrToProtect')}</strong> {ui('forExampleThisCouldIncludeRespondingToA')}
              </li>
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
              {ui('thePlatformWhereThisPolicyIsLocatedIs')}{' '}
              <Link href={EMAIL_PRIVACY_URL}>{ui('privacySynonymTo')}</Link>
              {ui('youCanAlsoWriteToUsAtThe')}{' '}
              <Link
                target="_blank"
                href="https://www.consumer.ftc.gov/articles/0031-protecting-your-childs-privacy-online"
              >
                {ui('here')}
              </Link>
              .
            </Typography>

            {/** Section 10 */}
            <Typography className={baseCSS}>{ui('choicesRegardingYourInformation')}</Typography>
            <Typography className={baseCSS}>{ui('youHaveCertainChoicesAboutHowWeUse')}</Typography>
            <Typography className={baseCSS}>{ui('smsMessages')}</Typography>
            <Typography className={baseCSS}>{ui('weMaySendYouSmsMessagesInOrder')}</Typography>
            <Typography className={baseCSS}>{ui('cookiesOtherTrackingTechnologies')}</Typography>
            <List>
              <li>
                <strong>{ui('cookies')}</strong> {ui('nonEssentialCookiesAreUsedOnlyWherePermitted')}{' '}
                <Link
                  target="_blank"
                  href="https://www.networkadvertising.org/understanding-online-advertising/what-are-my-options"
                >
                  {ui('clickHere')}
                </Link>
                {ui('noteThatDeletingOrBlockingCookiesMayImpact')}
              </li>
            </List>
            <Typography className={baseCSS}>{ui('ourDoNotTrackPolicy')}</Typography>
            <List>
              <li>
                <strong>{ui('someBrowsersHaveDoNotTrackFeaturesThat')}</strong>{' '}
                {ui('ifYouBlockCookiesCertainFeaturesOnOur')}
              </li>
              <li>{ui('optionsYouSelectAreBrowserAndDeviceSpecific')}</li>
            </List>

            {/** Section 11 */}
            <Typography className={baseCSS}>{ui('yourPrivacyRights')}</Typography>
            <Typography className={baseCSS}>{ui('basedOnYourStateOrCountryOfResidence')}</Typography>
            <List>
              <li>
                <strong>{ui('notice')}</strong> {ui('thisMeansThatYouCanRequestThatWe')}
              </li>
              <li>
                <strong>{ui('access')}</strong> {ui('thisMeansThatYouHaveTheRightTo')}
              </li>
              <li>
                <strong>{ui('deletion')}</strong> {ui('thisMeansThatYouCanRequestThatWe2')}
              </li>
              <li>
                <strong>{ui('correction')}</strong> {ui('thisMeansThatYouCanRectifyInaccuratePersonal')}
              </li>
              <li>
                <strong>{ui('erasure')}</strong> {ui('thisMeansThatYouHaveTheRightTo2')}
              </li>
              <li>
                <strong>{ui('objectToSpecificProcessing')}</strong> {ui('thisMeansThatYouMayObjectToProcessing')}
              </li>
              <li>
                <strong>{ui('restrictProcessing')}</strong> {ui('thisMeansThatYouMayRestrictProcessingOf')}
              </li>
              <li>
                <strong>{ui('withdrawConsent')}</strong> {ui('whereWeAreRelyingOnConsentToProcess')}
              </li>
              <li>
                <strong>{ui('limitTheUseOrDisclosureOfSensitivePersonal')}</strong>{' '}
                {ui('theCcpaProvidesARightForConsumersTo')}
              </li>
              <li>
                <strong>{ui('optOutOfTheSaleOrSharingOf')}</strong> {ui('youMayHaveTheRightToOptOut')}{' '}
                <strong>{ui('weDoNotKnowinglySellOrShareAny')}</strong>
              </li>
              <li>
                <strong>{ui('complaint')}</strong> {ui('youHaveARightToLodgeAComplaint')}
              </li>
            </List>
            <Typography className={baseCSS}>{ui('agentsThatYouHaveAuthorizedToActOn')}</Typography>
            <Typography className={baseCSS}>{ui('synonymOrThirdPartyProvidersMayUseMachine')}</Typography>
            <Typography className={baseCSS}>
              {ui('individualsWhoWishToExerciseTheirRightsAs')}{' '}
              <Link href={EMAIL_PRIVACY_URL}>{ui('privacySynonymTo')}</Link>
              {ui('pleaseIncludeYourNamePublicKeyAndEmail')}
              <Link href={EMAIL_PRIVACY_URL}> {ui('privacySynonymTo')}</Link>
              {ui('inAdditionYouMayDeleteYourAccountOr')}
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
              {ui('ifYouHaveAnyQuestionsCommentsOrConcerns')}{' '}
              <Link href={EMAIL_PRIVACY_URL}>{ui('privacySynonymTo')}</Link>.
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
