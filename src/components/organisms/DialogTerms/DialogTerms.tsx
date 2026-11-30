import { useTranslations } from 'next-intl';
import { Container } from '@/atoms/Container/Container';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/atoms/Dialog/Dialog';
import { Link } from '@/atoms/Link/Link';
import { LinkButton } from '@/atoms/LinkButton/LinkButton';
import { List } from '@/atoms/List/List';
import { Typography } from '@/atoms/Typography/Typography';

const EMAIL_URL = 'mailto:info@synonym.to';
const EMAIL_REPORT_URL = 'mailto:report@synonym.to';
const COPYRIGHT_URL = '/copyright';
const PRIVACY_URL = '/settings/privacy-safety';

interface DialogTermsProps {
  trigger?: React.ReactNode;
}

export function DialogTerms({ trigger }: DialogTermsProps) {
  const productText = useTranslations('ProductCopy');
  const terms = useTranslations('InterfaceText');
  const ui = useTranslations('DialogTerms');
  const baseCSS = 'text-muted-foreground text-base font-normal';
  const baseCSSItalic = 'text-muted-foreground text-base font-normal italic';

  const defaultTrigger = <LinkButton>{ui('termsOfService')}</LinkButton>;

  return (
    <Dialog>
      <DialogTrigger asChild>{trigger || defaultTrigger}</DialogTrigger>
      <DialogContent className="sm:max-w-xl" hiddenTitle="Terms of Service">
        <DialogHeader className="pr-6">
          <DialogTitle>{ui('termsOfService')}</DialogTitle>
        </DialogHeader>
        <Container className="h-[320px] overflow-y-auto pr-4">
          <Container className="flex-col gap-4">
            {/** Section 1 */}
            <Typography className={baseCSS}>
              {ui('termsAndConditions')}
              <br />
              {ui('effectiveDateOctober222026')}
            </Typography>
            <Typography className={baseCSS}>{ui('thankYouForUsingThePubkyPlatformAnd')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('pleaseReviewTheArbitrationProvisionSetForthBelow')}</strong>
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('theseTermsFormALegallyBindingAgreementBetween')}</strong>
            </Typography>

            {/** Section 2 */}
            <Typography className={baseCSS}>
              {ui('introduction')}
              <br />
              {ui('inOrderToAssistYourUnderstandingOfThese')} <Link href={EMAIL_URL}>{ui('infoSynonymTo')}</Link>{' '}
              {ui('beforeYouUseThePlatformAnyDecisionTo')}
            </Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionIntroducesSynonymAndTheseTerms')}</Typography>
            <Typography className={baseCSS}>
              {ui('theseTermsConstituteTheEntireAgreementAndUnderstanding')}
              <strong>{ui('you')}</strong>”, “<strong>{ui('your')}</strong>
              {ui('or')}
              <strong>{ui('user')}</strong>
              {ui('and')} {productText('synonymSoftwareSADeCV')}
              {ui('aCompanyOperatingUnderTheLawsOfThe')}
              <strong>{ui('synonym')}</strong>”, “<strong>{ui('we')}</strong>”, “<strong>{ui('us')}</strong>
              {ui('or')}
              <strong>{ui('our')}</strong>
              {ui('eachOfYouAndSynonymBeingA')}
              <strong>{ui('party')}</strong>
              {ui('andCollectivelyThe')}
              <strong>{ui('parties')}</strong>”).
            </Typography>
            <Typography className={baseCSS}>{ui('onlyEligibleUsersAsDescribedBelowArePermitted')}</Typography>

            {/** Section 3 */}
            <Typography className={baseCSS}>{ui('acceptanceOfTheseTermsAndConditionsThroughUse')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsYourAcceptanceOfTheseTerms')}</Typography>
            <Typography className={baseCSS}>{ui('theseTermsMayBeAmendedChangedOrUpdated')}</Typography>
            <Typography className={baseCSS}>{ui('accessOrUseOfThePlatformIsVoid')}</Typography>

            {/** Section 4 */}
            <Typography className={baseCSS}>{ui('requirementsToUseThePlatform')}</Typography>
            <Typography className={baseCSSItalic}>
              {ui('thisSectionExplainsTheRequirementsAndRestrictionsThat')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('userIdentityRequirements')}</strong>
              <br />
              {ui('youAcknowledgeAndAgreeThatInOrderTo')}
            </Typography>
            <List>
              <li>{ui('youMustBeAtLeastEighteen18Years')}</li>
              <li>{ui('weMustNotHavePreviouslyDisabledYourAccount')}</li>
              <li>{ui('youMustNotBeAConvictedSexOffender')}</li>
              <li>{ui('ifYouAreUnderEighteen18YearsOld')}</li>
              <li>{ui('ifYouAreUsingThePlatformOnBehalf')}</li>
            </List>
            <Typography className={baseCSS}>
              <strong>{ui('eligibleUsers')}</strong>
              <br />
              {ui('usersOfThePlatformShallBeEligibleUsers')}
            </Typography>

            {/** Section 5 */}
            <Typography className={baseCSS}>
              <strong>{ui('licenseToSynonym')}</strong>
              <br />
              {ui('whenYouSharePostOrUploadContentAs')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('licenseToUsers')}</strong>
              <br />
              {ui('youAlsoGrantEachOtherUserOfThe')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('removalOfContent')}</strong>
              <br />
              {ui('youMayRemoveYourContentFromThePlatform')}
            </Typography>
            <Typography className={baseCSS}>{ui('youCanReportSuspectedIllegalContentOrContent')}</Typography>

            {/** Section 6 */}
            <Typography className={baseCSS}>{ui('cryptographicKeysAndAccountRecovery')}</Typography>
            <Typography className={baseCSS}>
              {ui('thisSectionExplainsYourResponsibilitiesRegardingTheCryptographic')}
            </Typography>
            <Typography className={baseCSS}>{ui('yourPubkyAccountIsSecuredByCryptographicKeys')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('recoveryPhrase')}</strong> {ui('a12WordPhraseThatCanRestoreYour')}
              <br />
              <strong>{ui('encryptedBackupFile')}</strong> {ui('aPasswordProtectedPkarrFile')}
              <br />
              <strong>{ui('qrCode')}</strong> {ui('aScannableBackupOption')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('importantWeDoNotStoreYourPrivateKeys')}</strong>
            </Typography>
            <Typography className={baseCSS}>{ui('ifYouBelieveYourAccountCredentialsHaveBeen')}</Typography>

            {/** Section 7 */}
            <Typography className={baseCSS}>{ui('humanVerification')}</Typography>
            <Typography className={baseCSS}>{ui('thisSectionExplainsTheVerificationProcessRequiredTo')}</Typography>
            <Typography className={baseCSS}>{ui('toPreventSpamAndEnsureTheQualityOf')}</Typography>
            <List>
              <li>
                <strong>{ui('smsVerification')}</strong>
                {ui('youMayVerifyYourAccountByReceivingA')}
              </li>
              <li>
                <strong>{ui('lightningPaymentVerification')}</strong>
                {ui('youMayVerifyYourAccountByMakingA')}
              </li>
              <li>
                <strong>{ui('inviteCodeVerification')}</strong>
                {ui('youMayVerifyYourAccountUsingAnInvite')}
              </li>
            </List>

            {/** Section 8 */}
            <Typography className={baseCSS}>{ui('regionalAvailability')}</Typography>
            <Typography className={baseCSS}>
              {ui('thisSectionExplainsGeographicRestrictionsOnPlatformFeatures')}
            </Typography>
            <Typography className={baseCSS}>{ui('certainFeaturesAndVerificationMethodsMayNotBe')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('commerceFeatures')}</strong> {ui('buyingSellingAndPaidUnlocksOfDigitalContent')}
              <strong>{ui('commerceFeatures2')}</strong>
              {ui('areNotAvailableInTheEuropeanUnionIncluding')}
            </Typography>
            <Typography className={baseCSS}>{ui('thePlatformIsNotAvailableToUsersIn')}</Typography>

            {/** Section 9 */}
            <Typography className={baseCSS}>{ui('communityGuidelines')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsTheSynonymCommunityGuidelines')}</Typography>
            <Typography className={baseCSS}>{ui('synonymEnablesCreatorsOfContentToSubmitContent')}</Typography>
            <List>
              <li>{ui('contentWhichIncludesInWholeOrInPart')}</li>
              <li>{ui('contentThatIsSubjectToAnyThirdParty')}</li>
              <li>{ui('contentWhichDisplaysTheTrademarksOfAnotherPerson')}</li>
              <li>{ui('contentThatIsPornographicObsceneOrOfAn')}</li>
              <li>{ui('contentThatIsOffensiveIncludingHarassmentAndDiscrimination')}</li>
              <li>
                {ui('contentThat')}
                <List>
                  <li>{ui('promotesSupportsOrIncitesViolenceOrUnlawfulActs')}</li>
                  <li>{ui('promotesSupportsOrIncitesIndividualsAndOrGroups')}</li>
                  <li>{ui('promotesOrSupportsEntitiesAndOrPersonsDesignated')}</li>
                </List>
              </li>
              <li>{ui('contentThatExploitsChildrenUnderTheAgeOf')}</li>
              <li>{ui('contentThatDisplaysPromotesOrProvidesInstructionalInformation')}</li>
              <li>{ui('contentThatInfringesOrEncroachesOnTheRights')}</li>
              <li>{ui('anyOtherContentOrMaterialThatWeIn')}</li>
            </List>
            <Typography className={baseCSS}>{ui('weHaveTheSoleDiscretionToDecideWhether')}</Typography>
            <Typography className={baseCSS}>{ui('youShouldAlsoKnowThatInUsingThe')}</Typography>

            {/** Section 10 */}
            <Typography className={baseCSS}>{ui('complaintProcedure')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsHowToReportAViolation')}</Typography>
            <Typography className={baseCSS}>
              {ui('toReportAnyViolationOfOurTermsPlease')}
              <Link href={EMAIL_REPORT_URL}> {ui('reportSynonymTo')}</Link>
              {ui('pleaseUseTheWord')}
              <strong>{ui('complaint')}</strong>
              {ui('inTheSubjectLineAndIncludeTheFollowing')}
            </Typography>
            <List>
              <li>{ui('yourNameAndIfYouAreARegistered')}</li>
              <li>{ui('theBasisOfYourComplaintProvideAsMuch')}</li>
              <li>{ui('ifYourComplaintConcernsTheActivitiesOfOther')}</li>
              <li>{ui('ifYourComplaintConcernsParticularContentPleaseProvide')}</li>
              <li>{ui('ifYourComplaintConcernsAnyParticularListingOn')}</li>
            </List>
            <Typography className={baseCSS}>{ui('ifInOurDeterminationYourComplaintIsA')}</Typography>

            {/** Section 11 */}
            <Typography className={baseCSS}>{ui('complianceWithApplicableLaw')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionRequiresThatYouComplyWithAll')}</Typography>
            <Typography className={baseCSS}>{ui('youAgreeToComplyWithAllApplicableLaws')}</Typography>
            <Typography className={baseCSS}>{ui('youFurtherAgreeToComplyWithAllState')}</Typography>

            {/** Section 12 */}
            <Typography className={baseCSS}>{ui('privacyPolicy')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionProvidesALinkToOurPrivacy')}</Typography>
            <Typography className={baseCSS}>
              {ui('our2')} <Link href={PRIVACY_URL}>{ui('privacyPolicy2')}</Link>{' '}
              {ui('explainsHowWeTreatYourPersonalDataAnd')}
            </Typography>

            {/** Section 13 */}
            <Typography className={baseCSS}>{ui('intellectualProperty')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionLaysOutTheRequirementsToAbide')}</Typography>
            <Typography className={baseCSS}>{ui('youAffirmRepresentAndWarrantThatYouHave')}</Typography>
            <Typography className={baseCSS}>{ui('youFurtherRepresentAndWarrantThatAnyContent')}</Typography>
            <Typography className={baseCSS}>{ui('anyInfringementOrOtherViolationOfAThird')}</Typography>
            <Typography className={baseCSS}>
              {ui('ifYouBelieveYourCopyrightHasBeenInfringed')} <Link href={COPYRIGHT_URL}>{ui('takedownNotice')}</Link>
              {ui('weRespondToNoticesOfAllegedCopyrightInfringement')}
              <Link href={COPYRIGHT_URL}> {ui('takedownNotice')}</Link>.
            </Typography>
            <Typography className={baseCSS}>
              {ui('ifYouBelieveYourContentHasBeenWrongfully')}{' '}
              <Link href={COPYRIGHT_URL}>{ui('counterNotification')}</Link>
              {ui('pleaseNoteThatAnyPersonWhoKnowinglyMaterially')}
            </Typography>
            <Typography className={baseCSS}>{ui('synonymPoliciesProvideForTheTerminationInAppropriate')}</Typography>

            {/** Section 14 */}
            <Typography className={baseCSS}>{ui('pubkyMarket')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsPubkyMarketItDoesNot')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('whatPubkyMarketIs')}</strong>
              <br />
              {ui('pubkyMarketIsOurMarketplaceClientSellersMay')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('otherMarketplaces')}</strong>
              <br />
              {ui('theseTermsGovernPubkyMarketTheyDoNot')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('notAPartyToTheSale')}</strong>
              <br />
              {ui('aContractOfSaleIfAnyIsBetween')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('listingsAndTheIndex')}</strong>
              <br />
              {ui('listingsArePublishedByTheSellerOurCatalog')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('prohibitedGoods')}</strong>
              <br />
              {ui('youMustNotListOrBuyThroughPubky')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('paymentsNoSynonymFee')}</strong>
              <br />
              {ui('weDoNotChargeAFeeForPubky')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('howBuyersPaySellers')}</strong>
              <br />
              {ui('paymentIsFromBuyerToSellerByA')}
            </Typography>
            <List>
              <li>
                <strong>{ui('bitcoin')}</strong> {ui('paymentIsRequestedThroughPaykitAndSettlesTo')}
              </li>
              <li>
                <strong>{ui('paypal')}</strong> {ui('theBuyerPaysTheSellerSPaypalAddress')}
              </li>
            </List>
            <Typography className={baseCSS}>{ui('paypalBitkitAndSimilarToolsAreThirdParty')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('verificationAndLocks')}</strong>
              <br />
              {ui('weMayVerifyThatAPaymentAppearsTo')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('ordersShippingAndMessages')}</strong>
              <br />
              {ui('checkoutMayCollectADeliveryAddressAndOther')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('purchaseGuarantees')}</strong>
              <br />
              {ui('anyInAppControlLabelledAsAPurchase')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('taxes')}</strong>
              <br />
              {ui('youRemainResponsibleForTaxesOnYourSales')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('yourKeys')}</strong>
              <br />
              {ui('theRecoveryPhraseRulesInTheseTermsStill')}
            </Typography>

            {/** Section 15 */}
            <Typography className={baseCSS}>{ui('thirdPartyMaterials')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsTheRisksOfWebsitesAnd')}</Typography>
            <Typography className={baseCSS}>{ui('thePlatformMayProvideThirdPartyMaterialsAnd')}</Typography>
            <List>
              <li>{ui('theInformationSoftwareOrOtherMaterialAppearingOn')}</li>
              <li>{ui('thePerformanceOrOperationOfAnyThirdParty')}</li>
              <li>{ui('anyProductsOrServicesAdvertisedOrSoldOn')}</li>
              <li>{ui('theSellersOfAnyProductsOrServicesAdvertised')}</li>
              <li>{ui('theAccuracyCopyrightComplianceLegalityDecencyOrAny')}</li>
            </List>
            <Typography className={baseCSS}>{ui('ifYouDecideToAccessAnyThirdParty')}</Typography>
            <Typography className={baseCSS}>{ui('youUnderstandAcknowledgeAndAgreeThatWhereThe')}</Typography>
            <Typography className={baseCSS}>{ui('weDoNotGuaranteeThatThePlatformWill')}</Typography>

            {/** Section 16 */}
            <Typography className={baseCSS}>{ui('publishingAndDistributionOfContentViaThePlatform')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsThatWhileThePlatformMay')}</Typography>
            <Typography className={baseCSS}>{ui('weMayButAreNotObligedToHave')}</Typography>

            {/** Section 17 */}
            <Typography className={baseCSS}>{ui('prohibitedUses')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionSetsOutWhatYouMustNot')}</Typography>
            <Typography className={baseCSS}>{ui('youAgreeNotToEngageInAnyOf')}</Typography>
            <Typography className={baseCSS}>
              {ui('anyUseAsDescribedInThisSectionIs')}
              <strong>{ui('prohibitedUse')}</strong>
              {ui('ifSynonymDeterminesOrSuspectsThatYouHave')}
            </Typography>

            {/** Section 18 */}
            <Typography className={baseCSS}>{ui('noRepresentationBySynonym')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsThatWeDoNotMake')}</Typography>
            <Typography className={baseCSS}>
              {ui('synonymMakesNoRepresentationsWarrantiesCovenantsOrGuarantees')}
            </Typography>
            <Typography className={baseCSS}>{ui('withoutLimitingTheGeneralityOfTheAboveParagraph')}</Typography>

            {/** Section 19 */}
            <Typography className={baseCSS}>{ui('pubkyIsAProgressiveWebApplication')}</Typography>
            <Typography className={baseCSSItalic}>
              {ui('thisSectionExplainsCertainRequirementsAndRestrictionsBecause')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('progressiveWebApplication')}</strong>:
              <br />
              {ui('toUseThePubkyAppYouMustHave')}
            </Typography>

            {/** Section 20 */}
            <Typography className={baseCSS}>{terms('tax')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionMakesItClearThatYouAre')}</Typography>
            <Typography className={baseCSS}>{ui('itIsYourSoleResponsibilityToDetermineWhether')}</Typography>

            {/** Section 21 */}
            <Typography className={baseCSS}>{ui('responsibilitiesLimitationOfLiabilityAndIndemnity')}</Typography>
            <Typography className={baseCSSItalic}>{ui('inThisSectionWeLimitOurLiabilityTo')}</Typography>
            <Typography className={baseCSS}>{ui('toTheMaximumExtentPermittedByApplicableLaw')}</Typography>
            <Typography className={baseCSS}>{ui('youHerebyAgreeToReleaseSynonymAndIts')}</Typography>
            <Typography className={baseCSS}>{ui('toTheFullestExtentPermissibleByLawThe')}</Typography>

            {/** Section 22 */}
            <Typography className={baseCSS}>{ui('forceMajeure')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionExplainsThatWeCannotBeHeld')}</Typography>
            <Typography className={baseCSS}>{ui('synonymIsNotResponsibleForLossesCausedBy')}</Typography>

            {/** Section 23 */}
            <Typography className={baseCSS}>{ui('mandatoryResolutionOfDisputesThroughArbitration')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionRequiresThatMostDisputesRelatingTo')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('coveredClaims')}</strong>
              <br />
              {ui('exceptForExcludedClaimsDescribedInTheParagraph')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('excludedClaims')}</strong>
              <br />
              {ui('theFollowingClaimsAndCausesOfActionWill')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('delegation')}</strong>
              <br />
              {ui('theArbitratorWillHaveThePowerToHear')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('classActionWaiver')}</strong>
              <br />
              {ui('youAndSynonymExpresslyIntendAndAgreeThat')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('confidentiality')}</strong>
              <br />
              {ui('youAndSynonymAndAnyOtherArbitrationParties')}
            </Typography>

            {/** Section 24 */}
            <Typography className={baseCSS}>
              <strong>{ui('juryTrialWaiver')}</strong>
              <br />
              <strong>{ui('toTheFullestExtentPermittedByApplicableLaw')}</strong>
            </Typography>

            {/** Section 25 */}
            <Typography className={baseCSS}>{ui('definitions')}</Typography>
            <Typography className={baseCSSItalic}>{ui('inThisSectionWeDefineCertainTermsUsed')}</Typography>
            <Typography className={baseCSS}>{ui('inTheseTermsTheFollowingWordsHaveThe')}</Typography>
            <List>
              <li>
                “<strong>{ui('associates')}</strong>
                {ui('meansSynonymItsSubsidiariesAndAffiliatesAndTheir')}
              </li>
              <li>
                “<strong>{ui('communityGuidelines2')}</strong>
                {ui('meansThePubkyCommunityGuidelines')}
              </li>
              <li>
                “<strong>{ui('content')}</strong>
                {ui('meansUserGeneratedTextImagesVideosAndOther')}
              </li>
              <li>
                “<strong>{ui('law')}</strong>
                {ui('meansAllLawsStatutesOrdersRegulationsRulesTreaties')}
              </li>
              <li>
                “<strong>{ui('lciaRules')}</strong>
                {ui('meansLciaArbitrationRules2020')}
              </li>
              <li>
                “<strong>{ui('losses')}</strong>
                {ui('meansCollectivelyAnyClaimApplicationLossInjuryDelay')}
              </li>
              <li>
                “<strong>{ui('person')}</strong>
                {ui('includesAnIndividualAssociationPartnershipCorporationCompanyOther')}
              </li>
              <li>
                “<strong>{ui('privacyPolicy2')}</strong>
                {ui('meansThePubky')}
                <Link href={PRIVACY_URL}> {ui('privacyPolicy2')}</Link> {ui('locatedAt')}
                <Link href={PRIVACY_URL}> https://pubky.app/privacy</Link>.
              </li>
              <li>
                “<strong>{ui('prohibitedJurisdiction')}</strong>
                {ui('meansAnyOfCubaDemocraticPeopleSRepublic')}
              </li>
              <li>
                “<strong>{ui('pubkyApp')}</strong>
                {ui('meansTheProgressiveWebApplicationSoftwareNamedPubky')}
              </li>
              <li>
                &quot;<strong>{ui('pubkyMarket2')}</strong>
                {ui('meansTheSynonymOperatedCommerceClientAndRelated')}
              </li>
              <li>
                &quot;<strong>{ui('lockServer')}</strong>
                {ui('meansAServiceThatAppliesAccessConditionsIncluding')}
              </li>
              <li>
                “<strong>{ui('thirdPartyMaterialS')}</strong>
                {ui('meansSitesOnTheInternetSoftwareApplicationContent')}
              </li>
              <li>
                “<strong>{ui('users')}</strong>
                {ui('meansAllUsersAndOthersWhoAccessThe')}
              </li>
            </List>

            {/** Section 26 */}
            <Typography className={baseCSS}>{ui('miscellaneous')}</Typography>
            <Typography className={baseCSSItalic}>{ui('thisSectionContainsProvisionsRelatingToWhichLaw')}</Typography>
            <Typography className={baseCSS}>
              <strong>{ui('governingLaw')}</strong>
              <br />
              {ui('theseTermsShallBeGovernedByAndConstrued')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('noWaiverAvailableRemedies')}</strong>
              <br />
              {ui('anyFailureBySynonymToExerciseAnyOf')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('assignmentAndThirdPartyRights')}</strong>
              <br />
              {ui('theseTermsAndAnyOfTheRightsDuties')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('severability')}</strong>
              <br />
              {ui('ifAnyProvisionOfTheseTermsOrPart')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('electronicCommunicationsAndAcceptance')}</strong>
              <br />
              {ui('youAgreeAndConsentToReceiveElectronicallyAll')}
            </Typography>
            <Typography className={baseCSS}>
              <strong>{ui('terminationAndNoLiabilityForTermination')}</strong>
              <br />
              {ui('weReserveTheRightInOurSoleDiscretion')}
            </Typography>
            <Typography className={baseCSS}>{ui('inGeneralWeWillNotifyYouAtThe')}</Typography>
            <Typography className={baseCSS}>{ui('whereWeDisableOrDeleteYourAccountWe')}</Typography>
            <Typography className={baseCSS}>{ui('youAcknowledgeAndAgreeThatWeShallNot')}</Typography>
          </Container>
        </Container>
      </DialogContent>
    </Dialog>
  );
}
