const ADMIN_ACCOUNT_FIELDS = `
  uid
  email
  displayName
  bootstrap
`;

const ADMIN_MEDIA_RESOURCE_FIELDS = `
  serviceArea { id name }
  kind
  identity
  name
  scopes {
    id
    label
  }
`;

const ADMIN_IMAGE_FIELDS = `
  key
  stationIdentity
  position
  copyrightId
  stopIds
  isDefault
  title
  label
  sourceUrl
  author
  license
  licenseUrl
  lineIds
  service
`;

const ADMIN_IMAGE_LICENSE_FIELDS = `
  id
  license
  licenseUrl
`;

export const ADMIN_ACCOUNTS_QUERY = `
  query AdminAccounts {
    adminAccounts {
      ${ADMIN_ACCOUNT_FIELDS}
    }
  }
`;

export const GRANT_ADMIN_MUTATION = `
  mutation GrantAdmin($email: String!) {
    grantAdmin(email: $email) {
      ${ADMIN_ACCOUNT_FIELDS}
    }
  }
`;

export const REVOKE_ADMIN_MUTATION = `
  mutation RevokeAdmin($uid: String!) {
    revokeAdmin(uid: $uid)
  }
`;

export const ADMIN_MEDIA_RESOURCES_QUERY = `
  query AdminMediaResources($cityId: String!, $query: String!) {
    adminMediaResources(cityId: $cityId, query: $query) {
      ${ADMIN_MEDIA_RESOURCE_FIELDS}
    }
  }
`;

export const ADMIN_IMAGED_MEDIA_RESOURCES_QUERY = `
  query AdminImagedMediaResources($cityId: String!, $after: String) {
    adminImagedMediaResources(cityId: $cityId, after: $after) {
      resources {
        ${ADMIN_MEDIA_RESOURCE_FIELDS}
      }
      nextCursor
    }
  }
`;

export const ADMIN_IMAGES_QUERY = `
  query AdminImages($cityId: String!, $identity: String!) {
    adminImages(cityId: $cityId, identity: $identity) {
      ${ADMIN_IMAGE_FIELDS}
    }
  }
`;

export const UPLOAD_ADMIN_IMAGE_MUTATION = `
  mutation UploadAdminImage($cityId: String!, $file: File!, $metadata: AdminImageInput!) {
    uploadAdminImage(cityId: $cityId, file: $file, metadata: $metadata) {
      ${ADMIN_IMAGE_FIELDS}
    }
  }
`;

export const UPDATE_ADMIN_IMAGE_MUTATION = `
  mutation UpdateAdminImage($cityId: String!, $key: String!, $metadata: AdminImageInput!) {
    updateAdminImage(cityId: $cityId, key: $key, metadata: $metadata) {
      ${ADMIN_IMAGE_FIELDS}
    }
  }
`;

export const DELETE_ADMIN_IMAGE_MUTATION = `
  mutation DeleteAdminImage($cityId: String!, $key: String!) {
    deleteAdminImage(cityId: $cityId, key: $key)
  }
`;

export const ADMIN_IMAGE_LICENSES_QUERY = `
  query AdminImageLicenses {
    adminImageLicenses {
      ${ADMIN_IMAGE_LICENSE_FIELDS}
    }
  }
`;

export const CREATE_ADMIN_IMAGE_LICENSE_MUTATION = `
  mutation CreateAdminImageLicense($input: AdminImageLicenseInput!) {
    createAdminImageLicense(input: $input) {
      ${ADMIN_IMAGE_LICENSE_FIELDS}
    }
  }
`;

export const UPDATE_ADMIN_IMAGE_LICENSE_MUTATION = `
  mutation UpdateAdminImageLicense($id: String!, $input: AdminImageLicenseInput!) {
    updateAdminImageLicense(id: $id, input: $input) {
      ${ADMIN_IMAGE_LICENSE_FIELDS}
    }
  }
`;

export const DELETE_ADMIN_IMAGE_LICENSE_MUTATION = `
  mutation DeleteAdminImageLicense($id: String!) {
    deleteAdminImageLicense(id: $id)
  }
`;
