package com.cuevote.wrapper

// After the camera prompt ends without access, only a permission that is
// blocked for good sends the person to the app settings. Android tells this
// apart only indirectly: shouldShowRequestPermissionRationale is true after a
// first "Don't allow", false again once the system stops asking, and also
// false before anyone has decided, for example when the first prompt was
// closed with Back. So a refusal counts as final only when the system no
// longer offers the prompt and the person has said no before.
internal fun cameraBlockedForGood(systemWouldAskAgain: Boolean, refusedBefore: Boolean): Boolean =
    !systemWouldAskAgain && refusedBefore
