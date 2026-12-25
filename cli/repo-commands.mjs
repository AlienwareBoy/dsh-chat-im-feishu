// Domain-specific flags; provider disambiguates a slug present on two platforms.
export const platformCommands = Object.freeze({
  'repo-get':'repository provider',
  'repo-create':'provider! repository! description',
  'repo-update':'repository provider description!',
  'repo-delete':'repository! provider confirm!',
  'repo-file-create':'repository provider branch path! content! message!',
  'repo-file-update':'repository provider branch path! content! message! revision!',
  'repo-file-delete':'repository provider branch path! message! revision!',
  'repo-branch-list':'repository provider page',
  'repo-branch-create':'repository provider branch! from!',
  'repo-branch-delete':'repository provider branch! confirm!',
  'repo-mr-list':'repository provider page',
  'repo-mr-get':'repository provider number!',
  'repo-mr-create':'repository provider source! target-branch! title! description',
  'repo-mr-comment':'repository provider number! text!',
  'repo-mr-merge':'repository provider number!',
  'repo-mr-close':'repository provider number!',
});
